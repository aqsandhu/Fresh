// ============================================================================
// RIDER PASSWORD RESET BY ONE-TIME CODE (WhatsApp → SMS) — Dec 2026
// ----------------------------------------------------------------------------
// The feature must be OFF whenever no real code is sent: with OTP bypass on,
// the "code" is a fixed number everyone knows, and a reset would hand any
// rider account to anyone. These tests pin that switch, the WhatsApp request
// itself (against a fake Meta API), the quiet answer for unknown numbers, and
// what a successful reset does (new hash, sessions ended, lock cleared).
// ============================================================================

import { jest } from '@jest/globals';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { query } from '@/config/database';
import riderRoutes from '@/routes/rider.routes';
import * as otpStore from '@/services/otpStore.service';
import * as pinLockout from '@/config/pinLockout';
import { buildApp } from './helpers';

const mockQuery = query as jest.MockedFunction<typeof query>;
const app = buildApp('/api/rider', riderRoutes);
const ok = (rows: unknown[] = []): any => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });

const PHONE = '03001234567';
const E164 = '+923001234567';
const ENV_KEYS = [
  'OTP_BYPASS_ENABLED', 'OTP_PROVIDER', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_API_BASE_URL', 'WHATSAPP_OTP_TEMPLATE', 'SMS_PROVIDER', 'SMS_API_URL',
];
const saved: Record<string, string | undefined> = {};
const realFetch = global.fetch;

/** Real codes are being sent: backend mode, WhatsApp configured, bypass off. */
function liveOtp(): void {
  process.env.OTP_BYPASS_ENABLED = 'false';
  process.env.OTP_PROVIDER = 'backend';
  process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '1234567890';
  process.env.WHATSAPP_API_BASE_URL = 'https://wa.fake.test';
}

type Sql = { text: string; params: unknown[] };
let statements: Sql[];

/** A database with one verified rider on PHONE (or none). */
function db(hasRider = true): void {
  statements = [];
  mockQuery.mockImplementation((async (sql: unknown, params?: unknown[]) => {
    const text = String(sql);
    statements.push({ text, params: params || [] });
    if (text.includes('JOIN riders')) return ok(hasRider ? [{ id: 'user-r1' }] : []);
    if (text.startsWith('UPDATE users SET password_hash')) return ok([{ id: 'user-r1' }]);
    return ok([]);
  }) as never);
}

let fetchCalls: Array<{ url: string; init: RequestInit }>;
function fakeMeta(status = 200): void {
  fetchCalls = [];
  global.fetch = jest.fn(async (url: unknown, init?: unknown) => {
    fetchCalls.push({ url: String(url), init: (init || {}) as RequestInit });
    return { ok: status >= 200 && status < 300, status, text: async () => '{"messages":[{"id":"wamid.x"}]}' };
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  jest.spyOn(otpStore, 'ensureOtpTable').mockResolvedValue(true);
  jest.spyOn(otpStore, 'reserveOtpSend').mockResolvedValue({ allowed: true, reservationId: 'res-1' } as never);
  jest.spyOn(otpStore, 'completeOtpSend').mockResolvedValue({ expiresInSec: 300 } as never);
  jest.spyOn(otpStore, 'cancelOtpSend').mockResolvedValue(undefined);
  jest.spyOn(otpStore, 'generateOtpCode').mockReturnValue('482913');
  jest.spyOn(pinLockout, 'clearPinFailures').mockResolvedValue(undefined);
  db();
  fakeMeta();
});

afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  global.fetch = realFetch;
});

describe('switched off unless a real code can be sent', () => {
  it('OTP bypass on → the app is told not to offer it, and both steps refuse', async () => {
    process.env.OTP_BYPASS_ENABLED = 'true';
    process.env.OTP_PROVIDER = 'backend';
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '1234567890';

    const options = await request(app).get('/api/rider/auth-options');
    expect(options.body.data).toEqual({ passwordResetByCode: false, passwordResetByOffice: true });

    const start = await request(app).post('/api/rider/forgot-password/start').send({ phone: PHONE });
    expect(start.status).toBe(503);
    // The fixed bypass code must never change a rider's password.
    const reset = await request(app)
      .post('/api/rider/forgot-password/reset')
      .send({ phone: PHONE, code: '123789', newPassword: 'NewPass123' });
    expect(reset.status).toBe(503);
    expect(statements.some((s) => s.text.startsWith('UPDATE users'))).toBe(false);
    expect(fetchCalls).toHaveLength(0);
  });

  it('backend mode but no WhatsApp / SMS keys → off', async () => {
    process.env.OTP_PROVIDER = 'backend';
    const options = await request(app).get('/api/rider/auth-options');
    expect(options.body.data.passwordResetByCode).toBe(false);
    expect((await request(app).post('/api/rider/forgot-password/start').send({ phone: PHONE })).status).toBe(503);
  });

  it('Firebase mode (nothing set) → off', async () => {
    expect((await request(app).get('/api/rider/auth-options')).body.data.passwordResetByCode).toBe(false);
  });
});

describe('sending the code', () => {
  beforeEach(liveOtp);

  it('a rider gets the code on WhatsApp — Meta authentication template, the configured API address', async () => {
    expect((await request(app).get('/api/rider/auth-options')).body.data.passwordResetByCode).toBe(true);

    const res = await request(app).post('/api/rider/forgot-password/start').send({ phone: PHONE });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ phone: E164, resendInSec: expect.any(Number), expiresInSec: expect.any(Number) });
    // the code never comes back in the answer
    expect(JSON.stringify(res.body)).not.toContain('482913');

    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe('https://wa.fake.test/v21.0/1234567890/messages');
    expect((fetchCalls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer test-token');
    const body = JSON.parse(String(fetchCalls[0].init.body));
    expect(body).toMatchObject({ messaging_product: 'whatsapp', to: '923001234567', type: 'template' });
    expect(body.template.name).toBe('otp_code');
    expect(body.template.components).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: '482913' }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '482913' }] },
    ]);
    expect(otpStore.completeOtpSend).toHaveBeenCalledWith('res-1', E164, '482913', 'whatsapp');
  });

  it('a number that is not a rider gets the SAME answer and no message (no way to list rider numbers)', async () => {
    const rider = await request(app).post('/api/rider/forgot-password/start').send({ phone: PHONE });
    db(false);
    fakeMeta();
    const stranger = await request(app).post('/api/rider/forgot-password/start').send({ phone: PHONE });
    expect(stranger.status).toBe(200);
    expect(stranger.body).toEqual(rider.body);
    expect(fetchCalls).toHaveLength(0);
    expect(otpStore.reserveOtpSend).toHaveBeenCalledTimes(1); // only the rider's request reserved a send
  });

  it('asking again inside the cooldown is quiet too — no second message', async () => {
    (otpStore.reserveOtpSend as jest.Mock).mockResolvedValue({ allowed: false, reason: 'wait', retryAfterSec: 30 } as never);
    const res = await request(app).post('/api/rider/forgot-password/start').send({ phone: PHONE });
    expect(res.status).toBe(200);
    expect(fetchCalls).toHaveLength(0);
  });

  it('WhatsApp fails and there is no SMS gateway → 502, and the send slot is given back', async () => {
    fakeMeta(500);
    const res = await request(app).post('/api/rider/forgot-password/start').send({ phone: PHONE });
    expect(res.status).toBe(502);
    expect(otpStore.cancelOtpSend).toHaveBeenCalledWith('res-1');
    expect(otpStore.completeOtpSend).not.toHaveBeenCalled();
  });

  it('WhatsApp fails → falls back to the SMS gateway', async () => {
    process.env.SMS_PROVIDER = 'custom';
    process.env.SMS_API_URL = 'https://sms.fake.test/send?to={phone}&text={message}';
    fetchCalls = [];
    global.fetch = jest.fn(async (url: unknown, init?: unknown) => {
      fetchCalls.push({ url: String(url), init: (init || {}) as RequestInit });
      const whatsapp = String(url).startsWith('https://wa.fake.test');
      return { ok: !whatsapp, status: whatsapp ? 500 : 200, text: async () => 'OK' };
    }) as unknown as typeof fetch;

    const res = await request(app).post('/api/rider/forgot-password/start').send({ phone: PHONE });
    expect(res.status).toBe(200);
    expect(fetchCalls.map((c) => new URL(c.url).host)).toEqual(['wa.fake.test', 'sms.fake.test']);
    expect(decodeURIComponent(fetchCalls[1].url)).toContain('code: 482913');
    expect(otpStore.completeOtpSend).toHaveBeenCalledWith('res-1', E164, '482913', 'sms');
  });

  it('takes the number as the sign-in does (the rider app sends digits only: 923001234567)', async () => {
    jest.spyOn(otpStore, 'verifyStoredOtp').mockResolvedValue({ success: true, message: 'ok' } as never);
    for (const phone of ['923001234567', '0300-1234567', '+92 300 1234567']) {
      const start = await request(app).post('/api/rider/forgot-password/start').send({ phone });
      expect(start.status).toBe(200);
      expect(start.body.data.phone).toBe(E164);
      statements = [];
      expect((await request(app).post('/api/rider/forgot-password/request').send({ phone })).status).toBe(200);
      expect(statements[0].params).toEqual([E164]);
      const reset = await request(app).post('/api/rider/forgot-password/reset').send({ phone, code: '482913', newPassword: 'NewPass123' });
      expect(reset.status).toBe(200);
      expect(otpStore.verifyStoredOtp).toHaveBeenLastCalledWith(E164, '482913');
    }
  });

  it('a number that cannot exist gets a clean 400 on every step, never a 500', async () => {
    for (const [step, more] of [['start', {}], ['request', {}], ['reset', { code: '482913', newPassword: 'NewPass123' }]] as const) {
      const res = await request(app).post(`/api/rider/forgot-password/${step}`).send({ phone: '9230012345678', ...more });
      expect(res.status).toBe(400);
    }
    expect(statements).toHaveLength(0);
  });

  it('a malformed phone is refused before anything is looked up', async () => {
    const res = await request(app).post('/api/rider/forgot-password/start').send({ phone: '12345' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(statements).toHaveLength(0);
  });
});

describe('setting the new password', () => {
  beforeEach(liveOtp);

  it('right code → new password stored hashed, every old session ended, lock cleared', async () => {
    jest.spyOn(otpStore, 'verifyStoredOtp').mockResolvedValue({ success: true, message: 'ok' } as never);
    const res = await request(app)
      .post('/api/rider/forgot-password/reset')
      .send({ phone: PHONE, code: '482913', newPassword: 'NewPass123' });
    expect(res.status).toBe(200);
    expect(otpStore.verifyStoredOtp).toHaveBeenCalledWith(E164, '482913');

    const update = statements.find((s) => s.text.startsWith('UPDATE users SET password_hash'));
    expect(update).toBeDefined();
    expect(update!.text).toContain("role = 'rider'");
    const hash = String(update!.params[0]);
    expect(hash).not.toContain('NewPass123');
    expect(await bcrypt.compare('NewPass123', hash)).toBe(true);
    // the code is ended at once — it cannot change the password a second time
    expect(statements.some((s) => /UPDATE otp_codes SET expires_at = NOW\(\)/.test(s.text) && s.params[0] === E164)).toBe(true);
    // refresh tokens of that rider are revoked (signed out everywhere)
    expect(statements.some((s) => /refresh_tokens/i.test(s.text) && s.params.includes('user-r1'))).toBe(true);
    expect(pinLockout.clearPinFailures).toHaveBeenCalled();
  });

  it('wrong / expired code → 400 and nothing changes', async () => {
    jest.spyOn(otpStore, 'verifyStoredOtp').mockResolvedValue({ success: false, message: 'Invalid OTP' } as never);
    const res = await request(app)
      .post('/api/rider/forgot-password/reset')
      .send({ phone: PHONE, code: '000000', newPassword: 'NewPass123' });
    expect(res.status).toBe(400);
    expect(statements.some((s) => s.text.startsWith('UPDATE users'))).toBe(false);
  });

  it('a valid code for a number that is not a rider changes nothing (same answer as a wrong code)', async () => {
    db(false);
    jest.spyOn(otpStore, 'verifyStoredOtp').mockResolvedValue({ success: true, message: 'ok' } as never);
    const res = await request(app)
      .post('/api/rider/forgot-password/reset')
      .send({ phone: PHONE, code: '482913', newPassword: 'NewPass123' });
    expect(res.status).toBe(400);
    expect(statements.some((s) => s.text.startsWith('UPDATE users'))).toBe(false);
  });

  it('a short password or a malformed code is refused before the code is spent', async () => {
    const verify = jest.spyOn(otpStore, 'verifyStoredOtp');
    const short = await request(app)
      .post('/api/rider/forgot-password/reset')
      .send({ phone: PHONE, code: '482913', newPassword: 'short' });
    const badCode = await request(app)
      .post('/api/rider/forgot-password/reset')
      .send({ phone: PHONE, code: '48291', newPassword: 'NewPass123' });
    for (const res of [short, badCode]) {
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    expect(verify).not.toHaveBeenCalled();
  });
});
