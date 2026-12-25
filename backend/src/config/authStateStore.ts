// ============================================================================
// Where sign-in counters live when there is no Redis (security check S5,
// 8 Dec 2026).
//
// The per-account lockout (5 wrong PINs / passwords) and the sign-in rate
// limits were kept in the server's memory when REDIS_URL is not set — which is
// production today. Every restart or deploy wiped them, so a guesser got a
// fresh set of tries. They now live in Postgres (migration 77:
// auth_lockouts, rate_limit_hits) — the database the app already has.
//
// Order: Redis (REDIS_URL) → Postgres → server memory (while the tables are
// missing; the rate limits also while a database call fails). The per-account
// lockout refuses the try instead (503) when Postgres does not answer.
//
// The unit-test run (NODE_ENV=test) mocks the database module, so it keeps
// the memory store unless a test opts in. AUTH_STATE_STORE=memory forces the
// old behaviour (emergency switch).
// ============================================================================

import crypto from 'crypto';

let forcedForTests: boolean | null = null;

export function postgresAuthStateEnabled(): boolean {
  if (forcedForTests !== null) return forcedForTests;
  if (process.env.AUTH_STATE_STORE === 'memory') return false;
  return process.env.NODE_ENV !== 'test';
}

/** Tests only: switch the Postgres store on/off (null = back to the env rule). */
export function __setPostgresAuthStateForTests(on: boolean | null): void {
  forcedForTests = on;
}

/** Keys are stored hashed: no phone number / IP sits in these tables. */
export function hashedStateKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

/** 42P01 = the table does not exist yet (migration 77 not applied). */
export function isMissingTable(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === '42P01';
}
