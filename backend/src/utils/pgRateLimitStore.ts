// ============================================================================
// express-rate-limit store in Postgres (security check S5, 8 Dec 2026).
//
// Without REDIS_URL every limiter counted in server memory, so a restart or a
// deploy gave a guesser a fresh budget on the sign-in / OTP / refresh limits.
// The sign-in limiters now count in `rate_limit_hits` (migration 77). The
// general traffic limiters stay in memory on purpose — they guard load, not
// accounts, and a database write on every request would cost more than it
// protects.
//
// The store NEVER switches a limit off: while the table is missing or a
// database call fails it counts in memory instead (express-rate-limit's own
// MemoryStore), and goes back to Postgres on the next call that works.
// ============================================================================

import { MemoryStore, type Store, type Options, type IncrementResponse, type ClientRateLimitInfo } from 'express-rate-limit';
import { query } from '../config/database';
import { hashedStateKey, isMissingTable } from '../config/authStateStore';
import logger from './logger';

let tableMissing = false;
let lastSweepAt = 0;
let lastWarnAt = 0;

function warnOnce(message: string, err: unknown): void {
  if (Date.now() - lastWarnAt < 5 * 60 * 1000) return;
  lastWarnAt = Date.now();
  logger.warn(message, { err });
}

export class PgRateLimitStore implements Store {
  readonly prefix: string;
  readonly localKeys = false;
  private windowMs = 60_000;
  private readonly memory = new MemoryStore();

  constructor(name: string) {
    this.prefix = `rl:${name}:`;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.memory.init(options);
  }

  private key(key: string): string {
    return hashedStateKey(this.prefix + key);
  }

  private failed(err: unknown): void {
    if (isMissingTable(err)) {
      if (!tableMissing) logger.error('rate_limit_hits table missing — run the migrations (77). Sign-in limits count in server memory until then.');
      tableMissing = true;
      return;
    }
    warnOnce('Rate-limit Postgres store failed — counting in memory for now', err);
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    if (tableMissing) return this.memory.get(key);
    try {
      const r = await query(
        'SELECT hits, reset_at FROM rate_limit_hits WHERE key = $1 AND reset_at > NOW()',
        [this.key(key)]
      );
      const row = r.rows[0];
      return row ? { totalHits: Number(row.hits), resetTime: new Date(row.reset_at) } : undefined;
    } catch (err) {
      this.failed(err);
      return this.memory.get(key);
    }
  }

  async increment(key: string): Promise<IncrementResponse> {
    if (tableMissing) return this.memory.increment(key);
    try {
      // One atomic statement: a new window starts when the old one has ended.
      const r = await query(
        `INSERT INTO rate_limit_hits (key, hits, reset_at)
         VALUES ($1, 1, NOW() + ($2 || ' milliseconds')::interval)
         ON CONFLICT (key) DO UPDATE SET
           hits = CASE WHEN rate_limit_hits.reset_at <= NOW() THEN 1 ELSE rate_limit_hits.hits + 1 END,
           reset_at = CASE WHEN rate_limit_hits.reset_at <= NOW() THEN EXCLUDED.reset_at ELSE rate_limit_hits.reset_at END
         RETURNING hits, reset_at`,
        [this.key(key), String(this.windowMs)]
      );
      const row = r.rows[0];
      if (Date.now() - lastSweepAt > 10 * 60 * 1000) {
        lastSweepAt = Date.now();
        query('DELETE FROM rate_limit_hits WHERE reset_at < NOW()').catch(() => undefined);
      }
      return { totalHits: Number(row.hits), resetTime: new Date(row.reset_at) };
    } catch (err) {
      this.failed(err);
      return this.memory.increment(key);
    }
  }

  async decrement(key: string): Promise<void> {
    if (tableMissing) return this.memory.decrement(key);
    try {
      await query(
        'UPDATE rate_limit_hits SET hits = GREATEST(hits - 1, 0) WHERE key = $1 AND reset_at > NOW()',
        [this.key(key)]
      );
    } catch (err) {
      this.failed(err);
      await this.memory.decrement(key);
    }
  }

  async resetKey(key: string): Promise<void> {
    await this.memory.resetKey(key);
    if (tableMissing) return;
    try {
      await query('DELETE FROM rate_limit_hits WHERE key = $1', [this.key(key)]);
    } catch (err) {
      this.failed(err);
    }
  }

  shutdown(): void {
    this.memory.shutdown();
  }
}

/** Tests only. */
export function __resetPgRateLimitStoreStateForTests(): void {
  tableMissing = false;
  lastSweepAt = 0;
  lastWarnAt = 0;
}
