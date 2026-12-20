// ============================================================================
// SECURITY CHECK S1 (8 Dec 2026) — staff sessions come only from staff sign-ins
// ----------------------------------------------------------------------------
// The public customer sign-in (OTP, password, PIN, PIN reset) used to hand an
// admin account a full admin token, skipping the admin password AND the second
// step. These pin the three layers of the fix:
//   1. the controllers refuse staff accounts (staffSignInRefusal);
//   2. the one customer token minter refuses admin roles (issueTokenPair);
//   3. an admin refresh token without the admin scope cannot be renewed.
// The token guard itself (verifyAccessToken) is covered in jwt.test.ts.
// ============================================================================

import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import { query } from '@/config/database';
import { issueTokenPair, issueAdminTokenPair, rotateRefreshToken, ADMIN_USE_PANEL_MESSAGE } from '@/utils/authTokens';
import { staffSignInRefusal, RIDER_USE_APP_MESSAGE } from '@/controllers/auth/shared';

const mockQuery = query as jest.MockedFunction<typeof query>;
const ok = (rows: unknown[] = []): any => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });

beforeEach(() => {
  mockQuery.mockImplementation((async () => ok([{ id: 'rt-1' }])) as never);
});

describe('staffSignInRefusal', () => {
  it.each([
    ['admin', ADMIN_USE_PANEL_MESSAGE],
    ['super_admin', ADMIN_USE_PANEL_MESSAGE],
    ['rider', RIDER_USE_APP_MESSAGE],
  ])('refuses a %s account on the customer sign-in', (role, message) => {
    expect(staffSignInRefusal(role)).toBe(message);
  });

  it('lets customers through', () => {
    expect(staffSignInRefusal('customer')).toBeNull();
    expect(staffSignInRefusal(undefined)).toBeNull();
  });
});

describe('issueTokenPair (the customer / rider token minter)', () => {
  it.each(['admin', 'super_admin'])('refuses a %s account with 403 and writes nothing', async (role) => {
    await expect(issueTokenPair('u-1', '+923001234567', role as any)).rejects.toMatchObject({
      statusCode: 403,
      message: ADMIN_USE_PANEL_MESSAGE,
    });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('still issues customer tokens (no admin scope on them)', async () => {
    const tokens = await issueTokenPair('u-1', '+923001234567', 'customer' as any);
    expect((jwt.decode(tokens.accessToken) as any).scope).toBeUndefined();
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO refresh_tokens'), expect.anything());
  });

  it('the admin sign-in pair carries the admin scope', async () => {
    const tokens = await issueAdminTokenPair('a-1', '+923001234567', 'admin' as any);
    expect((jwt.decode(tokens.accessToken) as any).scope).toBe('admin');
    expect((jwt.decode(tokens.refreshToken) as any).scope).toBe('admin');
  });
});

describe('rotateRefreshToken', () => {
  it('refuses (401) to renew an admin account from a refresh token without the admin scope — and revokes it', async () => {
    await expect(rotateRefreshToken('a-1', '+923001234567', 'super_admin' as any, 'old.refresh.token', false)).rejects.toMatchObject({
      statusCode: 401,
    });
    const sqls = mockQuery.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => /UPDATE refresh_tokens/.test(s))).toBe(true); // revoked
    expect(sqls.some((s) => /INSERT INTO refresh_tokens/.test(s))).toBe(false); // nothing new issued
  });

  it('renews an admin session into an admin-scoped pair', async () => {
    const tokens = await rotateRefreshToken('a-1', '+923001234567', 'admin' as any, 'old.refresh.token', true);
    expect((jwt.decode(tokens.accessToken) as any).scope).toBe('admin');
  });

  it('renews customer and rider sessions as before', async () => {
    for (const role of ['customer', 'rider']) {
      const tokens = await rotateRefreshToken('u-1', '+923001234567', role as any, 'old.refresh.token');
      expect((jwt.decode(tokens.accessToken) as any).role).toBe(role);
    }
  });
});
