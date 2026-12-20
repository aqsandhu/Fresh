// ============================================================================
// OTP CHECK — security check S3 + S7 (8 Dec 2026)
// ----------------------------------------------------------------------------
// S7: codes are stored as an HMAC with a server-only key, so a copy of the
//     otp_codes table no longer lets anyone work the code out (a plain sha256
//     of a 6-digit code is undone by trying all 1,000,000 codes).
// S3: every try is COUNTED (atomic "attempts < max" UPDATE) BEFORE the code
//     is compared — guesses sent at the same moment can no longer all be
//     compared while each sees "0 tries used".
// ============================================================================

import { jest } from '@jest/globals';
import crypto from 'crypto';
import { query } from '@/config/database';
import { otpCodeMatches, verifyStoredOtp } from '@/services/otpStore.service';

const mockQuery = query as jest.MockedFunction<typeof query>;
const ok = (rows: unknown[] = []): any => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });

const PHONE = '+923001234567';
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const keyed = (phone: string, code: string) => {
  const key = crypto.createHash('sha256').update(`freshbazar-otp-v2:${process.env.OTP_HASH_SECRET || process.env.JWT_SECRET}`).digest();
  return crypto.createHmac('sha256', key).update(`${phone}:${code}`).digest('hex');
};

describe('otpCodeMatches (S7: keyed hash)', () => {
  it('matches the keyed hash of the right code for the right phone only', () => {
    const stored = keyed(PHONE, '482913');
    expect(otpCodeMatches(PHONE, '482913', stored)).toBe(true);
    expect(otpCodeMatches(PHONE, '482914', stored)).toBe(false);
    expect(otpCodeMatches('+923009999999', '482913', stored)).toBe(false);
  });

  it('the stored value is NOT the plain sha256 any more (a stolen table tells nothing)', () => {
    expect(keyed(PHONE, '482913')).not.toBe(sha(`${PHONE}:482913`));
  });

  it('a code sent just before the deploy (old unkeyed hash) still works once', () => {
    expect(otpCodeMatches(PHONE, '482913', sha(`${PHONE}:482913`))).toBe(true);
  });

  it('empty / malformed stored values never match', () => {
    expect(otpCodeMatches(PHONE, '482913', '')).toBe(false);
    expect(otpCodeMatches(PHONE, '482913', 'not-hex')).toBe(false);
  });
});

describe('verifyStoredOtp (S3: count first, then compare)', () => {
  let reserveRows: Array<{ id: string; code_hash: string; verified_at: Date | null }>;
  let liveCode = true;

  beforeEach(() => {
    reserveRows = [];
    liveCode = true;
    mockQuery.mockImplementation((async (sql: unknown) => {
      const text = String(sql);
      if (text.includes('information_schema.tables')) return ok([{ '?column?': 1 }]);
      if (/SET attempts = attempts \+ 1/.test(text)) return ok(reserveRows);
      if (text.includes('SELECT 1 FROM otp_codes')) return ok(liveCode ? [{ '?column?': 1 }] : []);
      return ok([]);
    }) as never);
  });

  it('the very first statement against the code is the counting UPDATE with "attempts < max"', async () => {
    reserveRows = [{ id: 'otp-1', code_hash: keyed(PHONE, '482913'), verified_at: null }];
    await verifyStoredOtp(PHONE, '111111');
    const sqls = mockQuery.mock.calls.map((c) => String(c[0])).filter((s) => s.includes('otp_codes') && !s.includes('information_schema'));
    expect(sqls[0]).toMatch(/SET attempts = attempts \+ 1/);
    expect(sqls[0]).toMatch(/attempts < \$2/);
  });

  it('wrong code → "Invalid OTP" (the try stays counted)', async () => {
    reserveRows = [{ id: 'otp-1', code_hash: keyed(PHONE, '482913'), verified_at: null }];
    await expect(verifyStoredOtp(PHONE, '111111')).resolves.toEqual({ success: false, message: expect.stringContaining('Invalid OTP') });
    expect(mockQuery.mock.calls.some((c) => /verified_at = COALESCE/.test(String(c[0])))).toBe(false);
  });

  it('no try left → refused even with the RIGHT code (it is never compared)', async () => {
    reserveRows = []; // the UPDATE matched nothing: attempts already at max
    await expect(verifyStoredOtp(PHONE, '482913')).resolves.toEqual({ success: false, message: expect.stringContaining('Too many wrong attempts') });
  });

  it('no live code → "expired"', async () => {
    liveCode = false;
    await expect(verifyStoredOtp(PHONE, '482913')).resolves.toEqual({ success: false, message: expect.stringContaining('expired') });
  });

  it('right code → verified, and the counted try is given back', async () => {
    reserveRows = [{ id: 'otp-1', code_hash: keyed(PHONE, '482913'), verified_at: null }];
    await expect(verifyStoredOtp(PHONE, '482913')).resolves.toEqual({ success: true, message: 'OTP verified' });
    const mark = mockQuery.mock.calls.find((c) => /verified_at = COALESCE/.test(String(c[0])));
    expect(String(mark?.[0])).toMatch(/attempts = GREATEST\(attempts - 1, 0\)/);
  });

  it('a code used more than 2 minutes ago is not accepted again', async () => {
    reserveRows = [{ id: 'otp-1', code_hash: keyed(PHONE, '482913'), verified_at: new Date(Date.now() - 5 * 60 * 1000) }];
    await expect(verifyStoredOtp(PHONE, '482913')).resolves.toEqual({ success: false, message: expect.stringContaining('already used') });
  });
});
