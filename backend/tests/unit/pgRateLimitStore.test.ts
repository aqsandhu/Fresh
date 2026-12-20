// ============================================================================
// SIGN-IN LIMITS SURVIVE A RESTART — security check S5 (8 Dec 2026)
// ----------------------------------------------------------------------------
// Without Redis the sign-in limiters counted in server memory, so every
// restart / deploy handed a guesser a fresh budget. They now count in
// Postgres (rate_limit_hits, migration 77). The store must never switch a
// limit OFF: when the table is missing or the database fails it counts in
// memory instead.
// ============================================================================

import { jest } from '@jest/globals';
import { query } from '@/config/database';
import { PgRateLimitStore, __resetPgRateLimitStoreStateForTests } from '@/utils/pgRateLimitStore';

const mockQuery = query as jest.MockedFunction<typeof query>;
const ok = (rows: unknown[] = []): any => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });

const makeStore = () => {
  const store = new PgRateLimitStore('auth');
  store.init({ windowMs: 15 * 60 * 1000 } as any);
  return store;
};

beforeEach(() => __resetPgRateLimitStoreStateForTests());

describe('PgRateLimitStore', () => {
  it('counts in Postgres with ONE atomic upsert that starts a new window when the old one ended', async () => {
    const reset = new Date(Date.now() + 60_000);
    mockQuery.mockResolvedValue(ok([{ hits: 3, reset_at: reset }]));
    const store = makeStore();
    await expect(store.increment('1.2.3.4')).resolves.toEqual({ totalHits: 3, resetTime: reset });
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/INSERT INTO rate_limit_hits/);
    expect(sql).toMatch(/ON CONFLICT \(key\) DO UPDATE/);
    expect(sql).toMatch(/reset_at <= NOW\(\) THEN 1/);
    expect(params[1]).toBe(String(15 * 60 * 1000));
  });

  it('never stores the raw key (IP / phone) — only a hash of it', async () => {
    mockQuery.mockResolvedValue(ok([{ hits: 1, reset_at: new Date() }]));
    await makeStore().increment('+923001234567');
    const key = String((mockQuery.mock.calls[0][1] as unknown[])[0]);
    expect(key).not.toContain('923001234567');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('different limiters never share a counter', async () => {
    mockQuery.mockResolvedValue(ok([{ hits: 1, reset_at: new Date() }]));
    await makeStore().increment('k');
    const other = new PgRateLimitStore('otp');
    other.init({ windowMs: 1000 } as any);
    await other.increment('k');
    const [a, b] = mockQuery.mock.calls
      .filter((c) => String(c[0]).includes('INSERT INTO rate_limit_hits'))
      .map((c) => (c[1] as unknown[])[0]);
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it('a database error never switches the limit off — it counts in memory', async () => {
    mockQuery.mockRejectedValue(Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }));
    const store = makeStore();
    expect((await store.increment('ip')).totalHits).toBe(1);
    expect((await store.increment('ip')).totalHits).toBe(2);
  });

  it('table not there yet (migration 77 not applied) → memory, and stops asking the database', async () => {
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('relation "rate_limit_hits" does not exist'), { code: '42P01' }));
    const store = makeStore();
    expect((await store.increment('ip')).totalHits).toBe(1);
    mockQuery.mockClear();
    expect((await store.increment('ip')).totalHits).toBe(2);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('get / decrement / resetKey read and write the same hashed row', async () => {
    const reset = new Date(Date.now() + 1000);
    mockQuery.mockResolvedValue(ok([{ hits: 4, reset_at: reset }]));
    const store = makeStore();
    await expect(store.get('ip')).resolves.toEqual({ totalHits: 4, resetTime: reset });
    await store.decrement('ip');
    await store.resetKey('ip');
    const sqls = mockQuery.mock.calls.map((c) => String(c[0]));
    expect(sqls[1]).toMatch(/GREATEST\(hits - 1, 0\)/);
    expect(sqls[2]).toMatch(/DELETE FROM rate_limit_hits WHERE key = \$1/);
    const keys = new Set(mockQuery.mock.calls.filter((c) => c[1]).map((c) => (c[1] as unknown[])[0]));
    expect(keys.size).toBe(1);
  });
});
