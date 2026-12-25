/**
 * Which new orders must ring, and when. Works from the server's list of
 * pending orders (its "unread" ones), so a page reload, a lost connection or
 * another computer cannot make it wrong:
 *
 * - the list is read every 25 s — also in a hidden tab and also when the live
 *   connection never comes up — and at once on a live event or a reconnect;
 * - an order rings every 5 s until it is looked at on this computer
 *   (lib/seenOrders.ts) or is no longer pending (handled here or elsewhere);
 * - an order older than 24 h does not ring: it stays in the counts, but a
 *   forgotten one must not ring for ever.
 */
import { isOrderSeen, onSeenOrdersChange } from '@/lib/seenOrders';

export interface PendingOrder {
  id: string;
  orderNumber: string;
  placedAt: string;
  isUrgent?: boolean;
}
export interface PendingOrders {
  orders: PendingOrder[];
  /** All pending orders, also when there are more than `orders` lists. */
  total: number;
}

export const POLL_MS = 25_000;
/** While the server does not answer: look again sooner. */
export const POLL_RETRY_MS = 10_000;
export const RING_EVERY_MS = 5_000;
export const RING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface OrderAlarmState {
  /** New orders nobody here has looked at yet, oldest first. */
  ringing: PendingOrder[];
  pendingTotal: number;
  /** How many times in a row the list could not be read. */
  failures: number;
}

interface OrderAlarmDeps {
  fetchPending: () => Promise<PendingOrders>;
  ring: () => void;
  /** Orders that just started to ring. */
  onNewOrders?: (orders: PendingOrder[]) => void;
  /** The server's list changed, or it can be read again after a failure. */
  onListChanged?: () => void;
}

const EMPTY: OrderAlarmState = { ringing: [], pendingTotal: 0, failures: 0 };

export class OrderAlarm {
  private state = EMPTY;
  private listeners = new Set<() => void>();
  private orders: PendingOrder[] = [];
  /** null until the first answer; then the newest order that was in it. */
  private newestAtStart: number | null = null;
  /** Orders that came while the panel was open → when we first saw them. */
  private arrivedAt = new Map<string, number>();
  /** Live announcements the list has not answered for yet. */
  private announced = new Map<string, PendingOrder>();
  private running = false;
  private run = 0;
  private reading = false;
  private readAgain = false;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private ringTimer: ReturnType<typeof setInterval> | undefined;
  private stopSeen: (() => void) | undefined;

  constructor(private deps: OrderAlarmDeps) {}

  getState = (): OrderAlarmState => this.state;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopSeen = onSeenOrdersChange(this.update);
    void this.refresh();
  }

  stop(): void {
    this.running = false;
    this.run += 1; // an answer still on its way is ignored
    this.reading = false;
    this.readAgain = false;
    clearTimeout(this.pollTimer);
    clearInterval(this.ringTimer);
    this.ringTimer = undefined;
    this.stopSeen?.();
    this.orders = [];
    this.newestAtStart = null;
    this.arrivedAt.clear();
    this.announced.clear();
    this.setState(EMPTY);
  }

  /** Read the pending orders now (live event, reconnect, tab shown again). */
  refresh = async (): Promise<void> => {
    if (!this.running) return;
    if (this.reading) {
      // That answer may have been made before this event — read once more.
      this.readAgain = true;
      return;
    }
    clearTimeout(this.pollTimer);
    this.reading = true;
    const run = this.run;
    let answer: PendingOrders | null = null;
    try {
      answer = await this.deps.fetchPending();
    } catch {
      /* counted below */
    }
    if (run !== this.run) return;
    this.reading = false;
    if (answer) this.accept(answer);
    else {
      this.setState({ ...this.state, failures: this.state.failures + 1 });
      this.ringAnnounced();
    }
    if (this.readAgain) {
      this.readAgain = false;
      void this.refresh();
      return;
    }
    this.pollTimer = setTimeout(this.refresh, answer ? POLL_MS : POLL_RETRY_MS);
  };

  /**
   * The live connection announced an order. The list decides (it knows the
   * selected city and whether the order is still pending); only while it
   * cannot be read does the announcement itself ring.
   */
  orderArrived(order: PendingOrder): void {
    this.announced.set(order.id, order);
    void this.refresh();
  }

  private ringAnnounced(): void {
    for (const [id, order] of this.announced) {
      if (this.orders.some((o) => o.id === id)) continue;
      this.arrivedAt.set(id, Date.now());
      this.orders = [...this.orders, order];
    }
    this.announced.clear();
    this.update();
  }

  private accept({ orders, total }: PendingOrders): void {
    const placed = (o: PendingOrder) => Date.parse(o.placedAt) || 0;
    if (this.newestAtStart === null) {
      this.newestAtStart = Math.max(0, ...orders.map(placed));
    } else {
      // Came while we were watching: new, whatever this computer's clock says.
      for (const o of orders) {
        if (placed(o) > this.newestAtStart && !this.arrivedAt.has(o.id)) this.arrivedAt.set(o.id, Date.now());
      }
    }
    for (const id of this.arrivedAt.keys()) if (!orders.some((o) => o.id === id)) this.arrivedAt.delete(id);
    // An answer asked for before the announcement says nothing about it.
    if (!this.readAgain) this.announced.clear();
    const ids = (list: PendingOrder[]) => list.map((o) => o.id).sort().join();
    const changed = this.state.failures > 0 || ids(orders) !== ids(this.orders);
    this.orders = orders;
    this.setState({ ...this.state, pendingTotal: total, failures: 0 });
    this.update();
    if (changed) this.deps.onListChanged?.();
  }

  private mustRing = (o: PendingOrder): boolean => {
    if (isOrderSeen(o.id)) return false;
    const now = Date.now();
    const since = Math.max(Date.parse(o.placedAt) || 0, this.arrivedAt.get(o.id) ?? 0);
    return now - since < RING_MAX_AGE_MS;
  };

  /** Work out again what rings; start or stop the repeating sound. */
  private update = (): void => {
    const ringing = this.orders
      .filter(this.mustRing)
      .sort((a, b) => Date.parse(a.placedAt) - Date.parse(b.placedAt));
    const before = new Set(this.state.ringing.map((o) => o.id));
    const started = ringing.filter((o) => !before.has(o.id));
    if (started.length > 0 || ringing.length !== before.size) this.setState({ ...this.state, ringing });
    if (started.length > 0) this.deps.onNewOrders?.(started);

    if (ringing.length > 0 && !this.ringTimer) {
      this.deps.ring();
      this.ringTimer = setInterval(() => {
        this.update();
        if (this.ringTimer) this.deps.ring();
      }, RING_EVERY_MS);
    } else if (ringing.length === 0) {
      clearInterval(this.ringTimer);
      this.ringTimer = undefined;
    }
  };

  private setState(next: OrderAlarmState): void {
    if (next === this.state) return;
    this.state = next;
    this.listeners.forEach((fn) => fn());
  }
}
