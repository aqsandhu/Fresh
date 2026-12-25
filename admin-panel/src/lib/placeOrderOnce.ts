// COPY of packages/shared-types/src/placeOrderOnce.ts — the admin panel's Vercel
// build does not build the shared packages. Change the original, then copy it
// here (placeOrderOnce.test.ts fails while the two differ).
// ============================================================================
// ONE CHECKOUT = ONE ORDER — the client half, shared by the website and the app
// (customer and restaurant checkout). Server half: backend utils/orderCheckout.
// ----------------------------------------------------------------------------
// "Place Order" on a weak signal: the order can be saved while its answer is
// lost, and the customer presses again. So:
//   1. every checkout gets its own id, kept on the device BEFORE it is sent
//      (it survives closing the app / the tab);
//   2. when no answer comes, the server is asked what became of that id — and
//      if nothing did, the same request is sent once more by itself;
//   3. pressing again re-uses the id, so the server answers with the order it
//      already has instead of making another one.
// A new id is made only once the outcome is known, so a customer who really
// wants the same order again simply gets it. Nothing in here may stop an
// order: if the device cannot store the id, the order is still sent.
// ============================================================================

export interface CheckoutStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): unknown;
  removeItem(key: string): unknown;
}

export interface CheckoutOrder {
  id: string;
  order_number?: string | null;
  total_amount?: number | string | null;
  status?: string | null;
  placed_at?: string | null;
}

export interface CheckoutReply {
  order: CheckoutOrder;
  /** The id had already become this order; nothing new was placed. */
  already_placed?: boolean;
  /** The mark of what was sent when that order was placed. */
  content_tag?: string | null;
}

export interface CheckoutRefBody {
  checkout_id: string;
  content_tag: string;
}

export interface PlaceOrderOnceOptions {
  storage: CheckoutStorage;
  /** One per kind of checkout, e.g. 'customer' / 'restaurant'. */
  scope: string;
  /** Everything that makes this order what it is: lines, address, time. */
  content: unknown;
  /** Steps before the order itself (push the cart). Must be safe to repeat. */
  prepare?: () => Promise<unknown>;
  /** Send the order with these two fields in the body. */
  send: (ref: CheckoutRefBody) => Promise<CheckoutReply>;
  /** What became of this id? null = no order. Throws when there is no answer. */
  lookup: (checkoutId: string) => Promise<CheckoutReply | null>;
  /**
   * An earlier press turned out to have placed `previous`, but the cart has
   * changed since (or it was long ago). true = place this one as well.
   */
  confirmAnother: (previous: CheckoutOrder) => Promise<boolean>;
  /** For tests. */
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface PlaceOrderOnceResult {
  order: CheckoutOrder;
  /** placed: just now · repeat: an earlier press had placed it · previous: the customer chose to keep only that earlier, different order. */
  outcome: 'placed' | 'repeat' | 'previous';
}

export const UNCONFIRMED_ORDER_MESSAGE =
  'The internet is weak, so we could not confirm your order yet. Please press the button again — you will not get two orders.';

/** The order may or may not exist; pressing again is safe. */
export class OrderUnconfirmedError extends Error {
  unconfirmed = true;
  constructor() {
    super(UNCONFIRMED_ORDER_MESSAGE);
    this.name = 'OrderUnconfirmedError';
  }
}

interface Attempt {
  id: string;
  tag: string;
  at: number;
  /** Sent at least once with no clear answer. */
  uncertain: boolean;
}

/** Same content within this time = the same press; later, the customer is asked. */
const SAME_PRESS_MS = 30 * 60 * 1000;
/** An unanswered checkout older than this is no longer brought up. */
const FORGET_AFTER_MS = 24 * 60 * 60 * 1000;
const RETRY_WAIT_MS = 1500;
/** The earlier order is over: this press is a new one. */
const CLOSED = ['delivered', 'cancelled', 'refunded'];

const storageKey = (scope: string) => `checkout-attempt:${scope}`;

type HttpishError = { response?: { status?: number } | null; status?: number } | null | undefined;

/** HTTP status of a failure; undefined when the server never answered. */
function answerOf(error: unknown): { answered: boolean; status?: number } {
  const e = error as HttpishError;
  if (e?.response) return { answered: true, status: e.response.status };
  if (typeof e?.status === 'number') return { answered: true, status: e.status };
  return { answered: false };
}

/** No answer from OUR server: nothing at all, or a gateway that gave up waiting for it. */
function gotNoAnswer(error: unknown): boolean {
  const a = answerOf(error);
  return !a.answered || a.status === 408 || a.status === 502 || a.status === 503 || a.status === 504;
}

/** JSON with sorted keys, so the same content always gives the same text. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** A short mark of the content (not a security feature: it is only compared with itself). */
export function checkoutContentTag(content: unknown): string {
  const text = stable(content);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}-${text.length}`;
}

/** Cart lines in one fixed order, so the order they were added in does not matter. */
export function checkoutLines(
  lines: { product_id: string; quantity: number; unit?: string; quality?: string }[]
): string[] {
  return lines.map((l) => `${l.product_id}:${l.unit || 'full'}:${l.quality || 'A'}:${l.quantity}`).sort();
}

/** A v4 UUID. Falls back to Math.random where the phone has no crypto; an id only has to be unique per account. */
export function newCheckoutId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  try {
    const id = c?.randomUUID?.();
    if (id) return id;
  } catch {
    /* not a secure page — use the fallback */
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    return (ch === 'x' ? r : (r & 3) | 8).toString(16);
  });
}

// (This package compiles without browser or node types.)
const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    (globalThis as unknown as { setTimeout: (fn: () => void, ms: number) => unknown }).setTimeout(resolve, ms)
  );

/** Notes the device refused to store. */
const unsaved = new Map<string, string>();

async function run(o: PlaceOrderOnceOptions): Promise<PlaceOrderOnceResult> {
  const key = storageKey(o.scope);
  const tag = checkoutContentTag(o.content);
  const now = o.now ?? Date.now;
  const wait = o.wait ?? pause;

  const save = async (a: Attempt) => {
    const note = JSON.stringify(a);
    try {
      await o.storage.setItem(key, note);
      if ((await o.storage.getItem(key)) === note) return;
    } catch {
      /* the order matters more than the note */
    }
    unsaved.set(key, note); // blocked or full storage: at least until the page / app closes
  };
  const forget = async () => {
    unsaved.delete(key);
    try {
      await o.storage.removeItem(key);
    } catch {
      /* worst case the next press asks about it once more */
    }
  };
  const load = async (): Promise<Attempt | null> => {
    let note = unsaved.get(key) ?? null;
    try {
      note = note ?? (await o.storage.getItem(key));
    } catch {
      /* storage blocked */
    }
    try {
      const a = JSON.parse(note || 'null') as Attempt | null;
      const age = a ? now() - a.at : 0;
      return a && typeof a.id === 'string' && age >= 0 && age < FORGET_AFTER_MS ? { ...a, uncertain: true } : null;
    } catch {
      return null;
    }
  };
  /** none: the server says there is no order · silent: no answer · refused: it answered, but not that (an older server, signed out). */
  const ask = async (id: string, tries: number): Promise<CheckoutReply | 'none' | 'silent' | 'refused'> => {
    for (let i = 0; i < tries; i++) {
      if (i > 0) await wait(RETRY_WAIT_MS);
      try {
        return (await o.lookup(id)) ?? 'none';
      } catch (error) {
        if (!gotNoAnswer(error)) return 'refused';
      }
    }
    return 'silent';
  };
  /** An order exists for this id. null = it does not settle this press: go on with a new id. */
  const settle = async (reply: CheckoutReply, a: Attempt): Promise<PlaceOrderOnceResult | null> => {
    const { order } = reply;
    let result: PlaceOrderOnceResult | null = null;
    if (!CLOSED.includes(String(order.status))) {
      const samePress = reply.content_tag === tag && now() - a.at < SAME_PRESS_MS;
      if (samePress) result = { order, outcome: 'repeat' };
      else if (!(await o.confirmAnother(order))) result = { order, outcome: 'previous' };
    }
    await forget();
    return result;
  };

  let attempt = await load();
  if (attempt) {
    // An earlier press never got its answer. Ask first: pushing the cart again
    // could be refused only because that order already took the last stock.
    const found = await ask(attempt.id, 1);
    if (typeof found === 'object') {
      const settled = await settle(found, attempt);
      if (settled) return settled;
      attempt = null;
    } else if (found === 'none') {
      attempt.at = now(); // that press never arrived: this one is the first
    }
  }

  let resent = false;
  for (;;) {
    const a: Attempt = attempt ?? { id: newCheckoutId(), tag, at: now(), uncertain: false };
    attempt = a;
    let sent = false;
    try {
      await o.prepare?.();
      await save(a);
      sent = true;
      const reply = await o.send({ checkout_id: a.id, content_tag: tag });
      if (!reply.already_placed) {
        await forget();
        return { order: reply.order, outcome: 'placed' };
      }
      const settled = await settle(reply, a);
      if (settled) return settled;
      attempt = null; // that order is over, or the customer wants this one too
    } catch (error) {
      const noAnswer = gotNoAnswer(error);
      if (sent && (noAnswer || (answerOf(error).status ?? 0) >= 500)) a.uncertain = true;

      if (!a.uncertain) {
        // Nothing can have been placed: refused by the server, or never sent.
        if (sent) await forget();
        if (!noAnswer || resent) throw error;
      } else {
        const found = await ask(a.id, 2);
        if (typeof found === 'object') {
          const settled = await settle(found, a);
          if (settled) return settled;
          attempt = null;
          continue;
        }
        if (found === 'silent') throw new OrderUnconfirmedError();
        if (found === 'refused' || !noAnswer) throw error;
        if (resent) throw new OrderUnconfirmedError();
      }
      // Still the same press: send it once more, with the same id.
      resent = true;
      await wait(RETRY_WAIT_MS);
    }
  }
}

const running = new Map<string, Promise<PlaceOrderOnceResult>>();

/** Place the order of this checkout exactly once. A second call while one is running joins it. */
export function placeOrderOnce(options: PlaceOrderOnceOptions): Promise<PlaceOrderOnceResult> {
  const current = running.get(options.scope);
  if (current) return current;
  const started = run(options).finally(() => running.delete(options.scope));
  running.set(options.scope, started);
  return started;
}
