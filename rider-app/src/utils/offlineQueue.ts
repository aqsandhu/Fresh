import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueuedAction, QueuedActionType, TaskActionPayload } from '../types';
import { STORAGE_KEYS } from './constants';
import { generateId } from './helpers';
import { readSendFailure, SendFailure } from './sendOutcome';

/**
 * Everything a rider does to a task (picked up, delivered + cash, problem,
 * photo) is written to the phone FIRST and removed only when the server has
 * confirmed it. Rules:
 *
 *  • An entry is never dropped for being old, for failing often, for a bad
 *    signal, an expired sign-in or a server fault — it is sent again.
 *  • It belongs to the rider who made it. It survives sign-out and restart and
 *    is sent only while that rider is signed in.
 *  • A real refusal moves it to "needs attention": the rider sees the reason,
 *    the office is told, and it stays until the rider removes it.
 *  • Per task the order is kept (pickup before delivery) and one entry is
 *    never sent twice at once. The server answers a repeat with "already done".
 *
 * Each entry has its own storage key, so writing one can never damage another.
 */

const PREFIX = STORAGE_KEYS.UNSENT_ENTRY;
const LEGACY_KEY = STORAGE_KEYS.OFFLINE_QUEUE;
const FIRST_WAIT_MS = 15_000;
const LONGEST_WAIT_MS = 2 * 60_000;

export type SubmitResult =
  | { kind: 'sent'; result: unknown }
  | { kind: 'refused'; status: number | null; message: string }
  /** Still on the phone. `saved: false` = the phone could not even store it. */
  | { kind: 'kept'; saved: boolean; message: string };

export interface QueueHandlers {
  /** The signed-in rider, or null. */
  owner: () => string | null;
  /** Sends one entry; resolves when the server confirmed it, throws otherwise. */
  send: (entry: QueuedAction) => Promise<unknown>;
  /** Tells the office about a refused entry. */
  report: (entry: QueuedAction, reportId: string) => Promise<unknown>;
  /** The entry is finished with: its photo file may go. */
  discard: (entry: QueuedAction) => void;
}

export interface ReplayResult {
  sent: QueuedAction[];
  refused: QueuedAction[];
}

type Waiter = (result: SubmitResult) => void;

const waitAfter = (failures: number): number => Math.min(FIRST_WAIT_MS * 2 ** Math.max(0, failures - 1), LONGEST_WAIT_MS);
const bySeq = (a: QueuedAction, b: QueuedAction): number => a.seq - b.seq;
const isProof = (e: QueuedAction): boolean => e.payload.action === 'proof';
const DUTY_LANE = 'duty';
/** Entries of one lane go out one after another, in order. */
const laneOf = (e: QueuedAction): string =>
  e.type === 'update_status' ? DUTY_LANE : `${String(e.payload.taskId ?? e.id)}${isProof(e) ? ':photo' : ''}`;

const toEntry = (raw: unknown): QueuedAction | null => {
  const e = raw as Partial<QueuedAction> | null;
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !e.payload || typeof e.payload !== 'object') return null;
  if (e.type !== 'task_action' && e.type !== 'update_status') return null;
  return {
    ...e,
    id: e.id,
    type: e.type,
    payload: e.payload,
    timestamp: Number(e.timestamp) || Date.now(),
    retryCount: Number(e.retryCount) || 0,
    riderId: typeof e.riderId === 'string' ? e.riderId : null,
    seq: Number(e.seq) || 0,
    state: e.state === 'attention' ? 'attention' : 'queued',
    nextAttemptAt: Number(e.nextAttemptAt) || 0,
  };
};

export class OfflineQueue {
  private entries = new Map<string, QueuedAction>();
  /** Entries whose last write to storage failed — written again at every change. */
  private unsaved = new Set<string>();
  private loading: Promise<void> | null = null;
  private lastSeq = 0;
  private listeners = new Set<(size: number) => void>();
  private snapshot: { version: number; owner: string | null; list: QueuedAction[] } | null = null;
  private version = 0;

  private lanes = new Map<string, Promise<boolean>>();
  private forcedLanes = new Set<string>();
  private waiters = new Map<string, Waiter[]>();
  private replaying: Promise<ReplayResult> | null = null;
  private forceReplay = false;
  private photos: Promise<void> | null = null;
  private reporting: Promise<void> | null = null;
  private tally: ReplayResult = { sent: [], refused: [] };

  private handlers: Partial<QueueHandlers> = {};

  configure(handlers: Partial<QueueHandlers>): void {
    this.handlers = { ...this.handlers, ...handlers };
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  private get owner(): string | null {
    return this.handlers.owner?.() ?? null;
  }

  private mine(e: QueuedAction): boolean {
    return e.riderId === null || e.riderId === this.owner;
  }

  /** The signed-in rider's entries, oldest first (same array until something changes). */
  getSnapshot = (): QueuedAction[] => {
    const owner = this.owner;
    if (!this.snapshot || this.snapshot.version !== this.version || this.snapshot.owner !== owner) {
      const list = owner ? [...this.entries.values()].filter((e) => this.mine(e) && !e.dismissed).sort(bySeq) : [];
      this.snapshot = { version: this.version, owner, list };
    }
    return this.snapshot.list;
  };

  /** Entries of the signed-in rider that still have to be sent. */
  async getQueue(): Promise<QueuedAction[]> {
    await this.load();
    return this.getSnapshot().filter((e) => e.state === 'queued');
  }

  async getQueueSize(): Promise<number> {
    return (await this.getQueue()).length;
  }

  /** Something to send, or a refusal the office has not heard about yet. */
  async hasWork(): Promise<boolean> {
    await this.load();
    if (!this.owner) return false;
    return [...this.entries.values()].some((e) => this.mine(e) && (e.state === 'queued' || this.unreported(e)));
  }

  /** Called with the number of waiting entries after every change. */
  subscribe = (listener: (size: number) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private changed(): void {
    this.version += 1;
    const size = this.getSnapshot().filter((e) => e.state === 'queued').length;
    this.listeners.forEach((l) => {
      try {
        l(size);
      } catch {
        /* a screen's error never breaks the queue */
      }
    });
  }

  // ── Storage ───────────────────────────────────────────────────────────────

  /** Reads the phone's storage once; a failed read is tried again next time. */
  load(): Promise<void> {
    if (!this.loading) {
      this.loading = this.readAll().catch((error) => {
        this.loading = null;
        console.error('[OfflineQueue] read failed:', error);
      });
    }
    return this.loading;
  }

  private async readAll(): Promise<void> {
    const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(PREFIX));
    const rows = keys.length ? await AsyncStorage.multiGet(keys) : [];
    for (const [key, raw] of rows) {
      let entry: QueuedAction | null = null;
      try {
        entry = raw ? toEntry(JSON.parse(raw)) : null;
      } catch {
        /* unreadable: left in storage as it is, the others go on */
      }
      if (!entry) console.error('[OfflineQueue] unreadable entry left in place:', key);
      else if (!this.entries.has(entry.id)) this.entries.set(entry.id, entry);
      this.lastSeq = Math.max(this.lastSeq, entry?.seq ?? 0);
    }
    await this.moveLegacyQueue();
    if (this.entries.size) this.changed();
  }

  /** Entries saved by app versions that kept one list for whoever was signed in. */
  private async moveLegacyQueue(): Promise<void> {
    const raw = await AsyncStorage.getItem(LEGACY_KEY);
    if (!raw) return;
    let list: unknown = null;
    try {
      list = JSON.parse(raw);
    } catch {
      /* handled below */
    }
    if (!Array.isArray(list)) {
      console.error('[OfflineQueue] old queue unreadable, kept aside');
      await AsyncStorage.setItem(`${LEGACY_KEY}_unreadable`, raw);
      await AsyncStorage.removeItem(LEGACY_KEY);
      return;
    }
    for (const item of list) {
      const entry = toEntry(item);
      if (!entry || this.entries.has(entry.id)) continue;
      entry.riderId = this.owner;
      entry.seq = this.nextSeq();
      entry.nextAttemptAt = 0;
      this.entries.set(entry.id, entry);
      // Not saved → keep the old list; it is read again on the next start.
      if (!(await this.save(entry))) return;
    }
    await AsyncStorage.removeItem(LEGACY_KEY);
  }

  private nextSeq(): number {
    this.lastSeq += 1;
    return this.lastSeq;
  }

  private async save(entry: QueuedAction): Promise<boolean> {
    try {
      await AsyncStorage.setItem(PREFIX + entry.id, JSON.stringify(entry));
      this.unsaved.delete(entry.id);
      return true;
    } catch (error) {
      this.unsaved.add(entry.id);
      console.error('[OfflineQueue] write failed:', error);
      return false;
    }
  }

  private async update(entry: QueuedAction, patch: Partial<QueuedAction>): Promise<boolean> {
    Object.assign(entry, patch);
    // Removed meanwhile (e.g. replaced by a newer entry): do not bring it back.
    if (this.entries.get(entry.id) !== entry) return true;
    const saved = await this.save(entry);
    this.changed();
    return saved;
  }

  private async remove(entry: QueuedAction, opts: { keepPhoto?: boolean } = {}): Promise<void> {
    this.entries.delete(entry.id);
    this.unsaved.delete(entry.id);
    this.changed();
    try {
      await AsyncStorage.removeItem(PREFIX + entry.id);
    } catch (error) {
      // It will be sent once more after a restart; the server answers "already done".
      console.error('[OfflineQueue] remove failed:', error);
    }
    if (!opts.keepPhoto) this.handlers.discard?.(entry);
  }

  // ── Adding ────────────────────────────────────────────────────────────────

  private create(type: QueuedActionType, payload: QueuedAction['payload']): QueuedAction {
    return {
      id: generateId(),
      type,
      payload,
      timestamp: Date.now(),
      retryCount: 0,
      riderId: this.owner,
      seq: this.nextSeq(),
      state: 'queued',
      nextAttemptAt: 0,
    };
  }

  /** Save for later without sending now (duty status). Only the newest duty change counts. */
  async addAction(type: QueuedActionType, payload: QueuedAction['payload']): Promise<string> {
    await this.load();
    if (type === 'update_status') await this.dropDutyChanges();
    const entry = this.create(type, payload);
    this.entries.set(entry.id, entry);
    await this.save(entry);
    this.changed();
    return entry.id;
  }

  /** A newer duty choice is made: older ones must not reach the server after it. */
  async dropDutyChanges(): Promise<void> {
    await this.load();
    for (const old of [...this.entries.values()]) {
      if (old.type === 'update_status' && this.mine(old)) await this.remove(old);
    }
    await this.lanes.get(DUTY_LANE); // one that is on its way right now arrives first
  }

  /**
   * Save a task action on the phone, then try to send it at once. The caller
   * learns whether the server has it, refused it, or it is waiting.
   */
  async submit(payload: TaskActionPayload): Promise<SubmitResult> {
    await this.load();
    const details = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined));
    // Pressed again while the first one still waits, or done again from the
    // task screen after a refusal: one entry, newest details.
    let entry = [...this.entries.values()]
      .filter((e) => e.type === 'task_action' && e.riderId === this.owner && e.payload.taskId === payload.taskId && e.payload.action === payload.action)
      .sort((a, b) => Number(a.state === 'attention') - Number(b.state === 'attention'))[0];
    const known = !!entry;
    if (!entry) entry = this.create('task_action', details);
    const { id } = entry;
    // Before the first await: a running lane may pick the entry up right away.
    const outcome = new Promise<SubmitResult>((resolve) => {
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]);
    });

    let saved: boolean;
    if (known) {
      const oldPhoto = entry.payload.proofUri;
      if (oldPhoto && payload.proofUri && oldPhoto !== payload.proofUri) this.handlers.discard?.({ ...entry });
      saved = await this.update(entry, { payload: { ...entry.payload, ...details }, state: 'queued', refusal: undefined, nextAttemptAt: 0 });
    } else {
      this.entries.set(id, entry);
      saved = await this.save(entry);
      this.changed();
    }

    void this.runLane(laneOf(entry), true);
    const result = await outcome;
    if (result.kind === 'refused') void this.reportRefusals(true);
    if (result.kind === 'sent') void this.sendPhotos(true);
    return result.kind === 'kept' ? { ...result, saved: saved || !this.unsaved.has(id) } : result;
  }

  // ── Sending ───────────────────────────────────────────────────────────────

  private nextInLane(lane: string): QueuedAction | undefined {
    return [...this.entries.values()]
      .filter((e) => e.state === 'queued' && this.mine(e) && laneOf(e) === lane)
      .sort(bySeq)[0];
  }

  private settle(id: string, result: SubmitResult): void {
    const waiting = this.waiters.get(id) ?? [];
    this.waiters.delete(id);
    waiting.forEach((resolve) => resolve(result));
  }

  /** Sends a lane's entries in order. Resolves true when nothing else should be tried now. */
  private runLane(lane: string, force: boolean): Promise<boolean> {
    if (force) this.forcedLanes.add(lane);
    const running = this.lanes.get(lane);
    if (running) return running;
    const run = (async () => {
      await null; // `lanes` must hold this run before it can finish
      let failure: SendFailure | null = null;
      try {
        for (let entry = this.nextInLane(lane); entry; entry = this.nextInLane(lane)) {
          if (!this.forcedLanes.has(lane) && entry.nextAttemptAt > Date.now()) break;
          failure = await this.attempt(entry);
          if (failure?.kind === 'kept') break;
        }
      } catch (error) {
        console.error('[OfflineQueue] lane failed:', error);
      } finally {
        // No await from here on: an entry added now starts a new run.
        this.lanes.delete(lane);
        this.forcedLanes.delete(lane);
        for (const id of [...this.waiters.keys()]) {
          const e = this.entries.get(id);
          if (e && laneOf(e) === lane) this.settle(id, { kind: 'kept', saved: true, message: failure?.message ?? '' });
        }
      }
      return failure?.stopAll ?? false;
    })();
    this.lanes.set(lane, run);
    return run;
  }

  /** One send. Returns null when the server confirmed it. */
  private async attempt(entry: QueuedAction): Promise<SendFailure | null> {
    const { owner } = this;
    const { send } = this.handlers;
    if (!owner || !send) return { kind: 'kept', status: null, message: '', stopAll: true };
    if (entry.riderId === null) await this.update(entry, { riderId: owner });
    if (this.unsaved.has(entry.id)) await this.save(entry);

    let result: unknown;
    try {
      result = await send(entry);
    } catch (error) {
      let failure = readSendFailure(error);
      // Someone else signed in while this was on its way: that answer was not
      // about this rider's entry.
      if (failure.kind === 'refused' && this.owner !== owner) failure = { ...failure, kind: 'kept', stopAll: true };
      if (failure.kind === 'refused') await this.refused(entry, failure);
      else {
        const retryCount = entry.retryCount + 1;
        await this.update(entry, { retryCount, nextAttemptAt: Date.now() + waitAfter(retryCount), lastError: failure.message });
      }
      return failure;
    }

    this.tally.sent.push(entry);
    const { action, taskId, proofUri, reference } = entry.payload;
    const photoWaits = [...this.entries.values()].some((e) => isProof(e) && e.payload.proofUri === proofUri);
    if (action === 'deliver' && proofUri && !photoWaits) {
      // The delivery is safe; its photo follows as an entry of its own. One
      // write under a new key, then the old key goes: a crash in between only
      // sends the delivery once more.
      const photo = this.create('task_action', { action: 'proof', taskId, proofUri, reference });
      photo.riderId = entry.riderId;
      photo.timestamp = entry.timestamp;
      this.entries.set(photo.id, photo);
      await this.save(photo);
    }
    await this.remove(entry, { keepPhoto: action === 'deliver' });
    if (action === 'deliver' || action === 'fail') {
      // A pickup refused earlier no longer matters once the task is finished.
      for (const old of [...this.entries.values()]) {
        if (old.state === 'attention' && old.payload.taskId === taskId && old.payload.action === 'pickup') await this.remove(old);
      }
    }
    this.settle(entry.id, { kind: 'sent', result });
    return null;
  }

  private async refused(entry: QueuedAction, failure: SendFailure): Promise<void> {
    const { status, message } = failure;
    const { action, taskId } = entry.payload;
    const answer: SubmitResult = { kind: 'refused', status, message };
    const laterStep = [...this.entries.values()].some(
      (e) => e.state === 'queued' && e.seq > entry.seq && !!taskId && e.payload.taskId === taskId && !isProof(e)
    );
    // Nothing is lost by letting go of: a duty switch (the app sends the
    // current one), a pickup whose delivery / problem report is next in line
    // and decides, or a tap the rider is looking at right now — except a
    // delivery: he may be holding cash the office must hear about.
    const seenOnScreen = this.waiters.has(entry.id) && action !== 'deliver';
    if (entry.type === 'update_status' || (action === 'pickup' && laterStep) || seenOnScreen) {
      console.warn('[OfflineQueue] refused:', entry.type, action, message);
      await this.remove(entry);
    } else {
      this.tally.refused.push(entry);
      await this.update(entry, {
        state: 'attention',
        refusal: { status, message, at: Date.now() },
        refusals: (entry.refusals ?? 0) + 1,
        nextAttemptAt: 0,
        retryCount: 0,
      });
    }
    this.settle(entry.id, answer);
  }

  /**
   * Send everything that waits. `force` ignores the waiting time after earlier
   * failures (app opened, signal back, "Send now"); the timer does not.
   * Only one replay runs at a time.
   */
  processQueue(force = false): Promise<ReplayResult> {
    this.forceReplay = this.forceReplay || force;
    if (this.replaying) return this.replaying;
    const run = (async () => {
      this.tally = { sent: [], refused: [] };
      const { tally } = this;
      try {
        await this.load();
        const lanes = [...new Set(this.getSnapshot().filter((e) => e.state === 'queued' && !isProof(e)).map(laneOf))];
        let stopped = false;
        for (const lane of lanes) {
          if (await this.runLane(lane, this.forceReplay)) {
            stopped = true;
            break;
          }
        }
        if (!stopped) {
          await this.reportRefusals(this.forceReplay);
          // Photos are big: they must not hold up the next delivery.
          void this.sendPhotos(this.forceReplay);
        }
      } finally {
        this.replaying = null;
        this.forceReplay = false;
      }
      return tally;
    })();
    this.replaying = run;
    return run;
  }

  private sendPhotos(force: boolean): Promise<void> {
    if (!this.photos) {
      this.photos = (async () => {
        await null;
        try {
          const lanes = [...new Set(this.getSnapshot().filter((e) => e.state === 'queued' && isProof(e)).map(laneOf))];
          for (const lane of lanes) if (await this.runLane(lane, force)) break;
        } finally {
          this.photos = null;
        }
        await this.reportRefusals(false);
      })();
    }
    return this.photos;
  }

  /** Resolves when no send is running (tests). */
  async idle(): Promise<void> {
    while (this.replaying || this.photos || this.reporting || this.lanes.size) {
      await Promise.all([this.replaying, this.photos, this.reporting, ...this.lanes.values()]);
    }
  }

  // ── Refused entries ───────────────────────────────────────────────────────

  private unreported(e: QueuedAction): boolean {
    return e.state === 'attention' && !!e.refusal && e.reportedReason !== e.refusal.message;
  }

  private reportRefusals(force: boolean): Promise<void> {
    if (!this.reporting) {
      this.reporting = (async () => {
        await null;
        try {
          for (const e of [...this.entries.values()].sort(bySeq)) {
            const { report } = this.handlers;
            if (!report || !this.owner || !this.mine(e) || !this.unreported(e)) continue;
            if (!force && e.nextAttemptAt > Date.now()) continue;
            const reason = e.refusal?.message ?? '';
            try {
              await report(e, (e.refusals ?? 1) > 1 ? `${e.id}#${e.refusals}` : e.id);
              if (e.dismissed) await this.remove(e);
              else await this.update(e, { reportedReason: reason, retryCount: 0, nextAttemptAt: 0 });
            } catch (error) {
              const retryCount = e.retryCount + 1;
              await this.update(e, { retryCount, nextAttemptAt: Date.now() + waitAfter(retryCount) });
              if (readSendFailure(error).stopAll) break;
            }
          }
        } finally {
          this.reporting = null;
        }
      })();
    }
    return this.reporting;
  }

  /** "Try again" on a refused entry: back in line, sent at once. */
  async retry(id: string): Promise<void> {
    await this.load();
    const entry = this.entries.get(id);
    if (!entry || entry.state !== 'attention' || !this.mine(entry)) return;
    await this.update(entry, { state: 'queued', refusal: undefined, retryCount: 0, nextAttemptAt: 0 });
    await this.runLane(laneOf(entry), true);
    await this.reportRefusals(true);
  }

  /** The rider removes a refused entry. The office is still told if it was not yet. */
  async dismiss(id: string): Promise<void> {
    await this.load();
    const entry = this.entries.get(id);
    if (!entry || entry.state !== 'attention' || !this.mine(entry)) return;
    if (this.unreported(entry)) {
      await this.update(entry, { dismissed: true });
      void this.reportRefusals(true);
    } else await this.remove(entry);
  }
}

export const offlineQueue = new OfflineQueue();
export default offlineQueue;
