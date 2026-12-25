// ============================================================================
// PER-ACCOUNT PIN BRUTE-FORCE LOCKOUT
// ============================================================================
// A 4-digit PIN is only 10,000 combinations, so a botnet can defeat an
// IP-based limiter trivially. We track failed attempts per phone and lock the
// account for an exponentially increasing window after each round of failures,
// regardless of source IP.
//
// State lives in Redis when REDIS_URL is set; otherwise in Postgres
// (auth_lockouts, migration 77 — S5, 8 Dec 2026), so the lockout survives
// restarts and deploys (Render restarts often — an in-memory-only counter
// reset on every restart, letting an attacker keep guessing). Server memory is
// used only while the table is missing. When Postgres does not answer, the try
// is REFUSED with a 503 "try again": it used to be let through on an empty
// memory count, and that count then replaced a lock already in the table.

import { getRedisClient } from './redis';
import { query } from './database';
import logger from '../utils/logger';
import { ApiError } from '../middleware/errorHandler';
import { postgresAuthStateEnabled, hashedStateKey, isMissingTable } from './authStateStore';

export const PIN_FAIL_THRESHOLD = 5;
export const PIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const PIN_LOCKOUT_BASE_MS = 15 * 60 * 1000;
const PIN_LOCKOUT_MAX_MS = 24 * 60 * 60 * 1000;

export interface PinLockoutEntry {
  fails: number;
  firstFailAt: number;
  lockedUntil: number;
  totalRounds: number;
}

const EMPTY: PinLockoutEntry = { fails: 0, firstFailAt: 0, lockedUntil: 0, totalRounds: 0 };

const memory = new Map<string, PinLockoutEntry>();

const redisKey = (phone: string) => `pinlock:${phone}`;

/**
 * Password-login lockouts (customer/admin/rider) reuse this store: same
 * failure threshold, same escalating windows, same Redis persistence. The
 * scope prefix keeps password failures from mixing with PIN failures (or with
 * each other) for the same phone number.
 */
export const passwordLockKey = (scope: 'user' | 'admin' | 'rider' | 'shareholder', phone: string): string =>
  `pw:${scope}:${phone}`;

// Keep the record alive across the whole escalation-retention horizon so that
// repeated lock rounds keep escalating (a 15-min lockout that expired at the
// same time as the 15-min failure window used to wipe totalRounds, defeating
// the exponential backoff entirely). After this idle period with no activity
// the key expires and escalation history is forgotten.
function ttlMs(_entry: PinLockoutEntry, _now: number): number {
  return PIN_LOCKOUT_MAX_MS;
}

// ── Postgres store (no Redis) ───────────────────────────────────────────────
let pgTableMissing = false;
let lastSweepAt = 0;

const LOCKOUT_UNAVAILABLE_MESSAGE = 'We could not check this right now. Please try again in a moment.';

/**
 * Runs a Postgres step; undefined = Postgres is not the store here (caller uses
 * memory). A failed step throws a 503: the count is not known.
 */
async function pgStep<T>(step: () => Promise<T>): Promise<T | undefined> {
  if (pgTableMissing || !postgresAuthStateEnabled()) return undefined;
  try {
    return await step();
  } catch (err) {
    if (isMissingTable(err)) {
      pgTableMissing = true;
      logger.error('auth_lockouts table missing — run the migrations (77). Lockouts are kept in server memory until then.');
      return undefined;
    }
    logger.warn('PIN lockout Postgres step failed — the try is refused', { err });
    throw new ApiError(LOCKOUT_UNAVAILABLE_MESSAGE, 503);
  }
}

async function pgRead(phone: string): Promise<{ found: boolean; entry: PinLockoutEntry | null } | undefined> {
  return pgStep(async () => {
    const r = await query(
      'SELECT entry FROM auth_lockouts WHERE key = $1 AND expires_at > NOW()',
      [hashedStateKey(phone)]
    );
    const raw = r.rows[0]?.entry;
    if (!raw) return { found: true, entry: null };
    return { found: true, entry: (typeof raw === 'string' ? JSON.parse(raw) : raw) as PinLockoutEntry };
  });
}

async function pgWrite(phone: string, entry: PinLockoutEntry, ttl: number): Promise<boolean> {
  const ok = await pgStep(async () => {
    await query(
      `INSERT INTO auth_lockouts (key, entry, expires_at)
       VALUES ($1, $2::jsonb, NOW() + ($3 || ' milliseconds')::interval)
       ON CONFLICT (key) DO UPDATE SET entry = EXCLUDED.entry, expires_at = EXCLUDED.expires_at`,
      [hashedStateKey(phone), JSON.stringify(entry), String(Math.ceil(ttl))]
    );
    // Housekeeping at most every 10 minutes.
    if (Date.now() - lastSweepAt > 10 * 60 * 1000) {
      lastSweepAt = Date.now();
      query('DELETE FROM auth_lockouts WHERE expires_at < NOW()').catch(() => undefined);
    }
    return true;
  });
  return ok === true;
}

async function pgRemove(phone: string): Promise<boolean> {
  const ok = await pgStep(async () => {
    await query('DELETE FROM auth_lockouts WHERE key = $1', [hashedStateKey(phone)]);
    return true;
  });
  return ok === true;
}

/** Keys whose last Redis read failed: what we know comes from memory, so it must not overwrite Redis. */
const redisUnread = new Set<string>();

async function readRaw(phone: string): Promise<PinLockoutEntry | null> {
  const redis = getRedisClient();
  if (redis) {
    try {
      const raw = (await redis.call('GET', redisKey(phone))) as string | null;
      redisUnread.delete(phone);
      return raw ? (JSON.parse(raw) as PinLockoutEntry) : null;
    } catch (err) {
      logger.warn('PIN lockout Redis read failed — using in-memory fallback', { err });
      redisUnread.add(phone);
    }
  } else {
    const fromPg = await pgRead(phone);
    if (fromPg) return fromPg.entry;
  }
  return memory.get(phone) ?? null;
}

async function writeRaw(phone: string, entry: PinLockoutEntry, now: number): Promise<void> {
  const redis = getRedisClient();
  if (redis && !redisUnread.has(phone)) {
    try {
      await redis.call(
        'SET',
        redisKey(phone),
        JSON.stringify(entry),
        'PX',
        String(Math.ceil(ttlMs(entry, now)))
      );
      return;
    } catch (err) {
      logger.warn('PIN lockout Redis write failed — using in-memory fallback', { err });
    }
  } else if (!redis && (await pgWrite(phone, entry, ttlMs(entry, now)))) {
    return;
  }
  memory.set(phone, entry);
}

async function remove(phone: string): Promise<void> {
  const redis = getRedisClient();
  if (redis) {
    try {
      await redis.call('DEL', redisKey(phone));
      return;
    } catch (err) {
      logger.warn('PIN lockout Redis delete failed — using in-memory fallback', { err });
    }
  } else if (await pgRemove(phone)) {
    memory.delete(phone);
    return;
  }
  memory.delete(phone);
}

export async function getPinLockoutState(phone: string): Promise<PinLockoutEntry> {
  const now = Date.now();
  const entry = await readRaw(phone);
  if (!entry) return { ...EMPTY };

  // Still inside an active lockout window.
  if (entry.lockedUntil && entry.lockedUntil > now) return entry;

  // Forget everything (including escalation history) after a long idle period.
  const lastActivity = Math.max(entry.firstFailAt, entry.lockedUntil);
  if (lastActivity && now - lastActivity > PIN_LOCKOUT_MAX_MS) {
    await remove(phone);
    return { ...EMPTY };
  }

  // The rolling failure window elapsed: reset the consecutive-failure counter
  // but RETAIN totalRounds so the next round of failures escalates the lockout.
  if (entry.firstFailAt && now - entry.firstFailAt > PIN_FAIL_WINDOW_MS) {
    return { fails: 0, firstFailAt: 0, lockedUntil: 0, totalRounds: entry.totalRounds };
  }

  return entry;
}

// ── One step at a time per account (B39) ────────────────────────────────────
// Read-then-write on the store let simultaneous requests overwrite each other
// and all pass the lock check. Every change for one key now runs in order
// inside this server (memory, Postgres and Redis stores alike). Several
// servers sharing one store would need a database-side lock — today there is
// one server (render.yaml).
const queues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, step: () => Promise<T>): Promise<T> {
  const before = queues.get(key) ?? Promise.resolve();
  const run = before.then(step, step);
  const settled = run.then(() => undefined, () => undefined);
  queues.set(key, settled);
  settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}

// ── Giving tries back while the store is down ───────────────────────────────
// Clearing after a right answer and handing a try back must not fail the
// sign-in, and must not be lost either (a right PIN would stay counted as
// wrong): a step that did not get through is done before the next try.
const owed = new Map<string, Array<() => Promise<void>>>();

async function settleOwed(phone: string): Promise<void> {
  const steps = owed.get(phone);
  while (steps?.length) {
    await steps[0]();
    steps.shift();
  }
  owed.delete(phone);
}

async function giveBack(phone: string, step: () => Promise<void>): Promise<void> {
  try {
    await settleOwed(phone);
    await step();
  } catch (err) {
    logger.warn('PIN lockout: a try could not be given back yet — done before the next one', { err });
    owed.set(phone, [...(owed.get(phone) ?? []), step]);
  }
}

/** One more failure for this key (and the lock once the threshold is hit). */
async function countFailure(phone: string): Promise<{ lockedUntil: number; fails: number }> {
  const now = Date.now();
  const current = await getPinLockoutState(phone);
  // A running lock is never shortened or replaced by a new count.
  if (current.lockedUntil > now) return { lockedUntil: current.lockedUntil, fails: current.fails };
  const fails = current.fails + 1;
  let lockedUntil = 0;
  let totalRounds = current.totalRounds;
  if (fails >= PIN_FAIL_THRESHOLD) {
    totalRounds += 1;
    lockedUntil = now + Math.min(PIN_LOCKOUT_BASE_MS * 2 ** (totalRounds - 1), PIN_LOCKOUT_MAX_MS);
  }
  const next: PinLockoutEntry = {
    fails: lockedUntil ? 0 : fails,
    firstFailAt: current.firstFailAt || now,
    lockedUntil,
    totalRounds,
  };
  await writeRaw(phone, next, now);
  return { lockedUntil, fails };
}

export async function registerPinFailure(
  phone: string
): Promise<{ lockedUntil: number; fails: number }> {
  return oneAtATime(phone, async () => {
    await settleOwed(phone);
    return countFailure(phone);
  });
}

/**
 * B39: reserve this attempt BEFORE the (slow) PIN / password check — refused
 * while locked, otherwise counted right away. At most PIN_FAIL_THRESHOLD
 * guesses per round, however many arrive at the same moment. Throws a 503 when
 * the count cannot be read or written. The try that
 * reaches the threshold is still checked; a right answer clears everything
 * (clearPinFailures), a wrong one leaves the lock in place.
 */
export async function reservePinAttempt(
  phone: string
): Promise<{ allowed: boolean; lockedUntil: number; fails: number }> {
  return oneAtATime(phone, async () => {
    await settleOwed(phone);
    const state = await getPinLockoutState(phone);
    if (state.lockedUntil && state.lockedUntil > Date.now()) {
      return { allowed: false, lockedUntil: state.lockedUntil, fails: state.fails };
    }
    const { lockedUntil, fails } = await countFailure(phone);
    return { allowed: true, lockedUntil, fails };
  });
}

/**
 * Give one reserved attempt back — for a step that was not a wrong answer
 * (the admin's correct password that is now asked for the one-time code).
 * Before B39 such a step was never counted. A lock that this very attempt
 * caused is undone too; any other lock stays.
 */
export async function releasePinAttempt(
  phone: string,
  reservation: { allowed: boolean; lockedUntil: number }
): Promise<void> {
  if (!reservation.allowed) return;
  await oneAtATime(phone, () => giveBack(phone, async () => {
    const now = Date.now();
    const state = await getPinLockoutState(phone);
    if (reservation.lockedUntil > 0 && state.lockedUntil === reservation.lockedUntil) {
      await writeRaw(phone, {
        fails: PIN_FAIL_THRESHOLD - 1,
        firstFailAt: state.firstFailAt || now,
        lockedUntil: 0,
        totalRounds: Math.max(0, state.totalRounds - 1),
      }, now);
      return;
    }
    if (state.lockedUntil && state.lockedUntil > now) return;
    if (state.fails > 0) await writeRaw(phone, { ...state, fails: state.fails - 1 }, now);
  }));
}

/**
 * After a reserved attempt turned out wrong: nothing more to count (the
 * reservation did) — just whether the account is now locked.
 */
export async function pinAttemptFailed(phone: string): Promise<{ lockedUntil: number; fails: number }> {
  return oneAtATime(phone, async () => {
    const state = await getPinLockoutState(phone);
    return { lockedUntil: state.lockedUntil > Date.now() ? state.lockedUntil : 0, fails: state.fails };
  });
}

export async function clearPinFailures(phone: string): Promise<void> {
  await oneAtATime(phone, () => {
    owed.delete(phone); // clearing covers whatever was still owed
    return giveBack(phone, () => remove(phone));
  });
}
