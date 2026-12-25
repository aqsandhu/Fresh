// ============================================================================
// CUSTOMER SIGN-UP / SIGN-IN / PIN / PUSH TOKEN on a REAL database
// (E2E_DATABASE_URL). Real one-time codes (OTP_PROVIDER=backend): the code is
// stored exactly as the sender stores it, nothing is delivered.
//
// Every check here is something a customer saw go wrong (25 Dec 2026 list):
// a wrong code only refused on the next page, a correct PIN called wrong after
// one lost database connection, sent to the one-time code although a PIN
// exists, another person's notifications on a shared phone.
// ============================================================================
/* eslint-disable @typescript-eslint/no-explicit-any */
import express from 'express';
import request from 'supertest';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;
const newPhone = () => `+92341${String(Math.floor(1000000 + Math.random() * 8999999))}`;

suite('customer sign-in on a real database', () => {
  let app: express.Express;
  let db: any;
  let otp: any;
  let pinAuth: any;

  const post = (url: string, body: object, token?: string) => {
    const r = request(app).post(`/api${url}`);
    if (token) r.set('Authorization', `Bearer ${token}`);
    return r.send(body);
  };
  const sendCode = (phone: string, code: string) => otp.persistOtp(phone, code, 'sms', null);
  const row = async (phone: string) => (await db.query('SELECT * FROM users WHERE phone = $1', [phone])).rows[0];

  /** Sign-up the way the new app and website do it. */
  async function signUp(name = 'Ali Raza', pin = '4826') {
    const phone = newPhone();
    await sendCode(phone, '482193');
    const check = await post('/auth/verify-otp', { phone, code: '482193', purpose: 'register' });
    const reg = await post('/auth/verify-register', { phone, verificationToken: check.body.data.verificationToken, full_name: name });
    const token = reg.body.data.tokens.accessToken as string;
    const refreshToken = reg.body.data.tokens.refreshToken as string;
    await post('/auth/set-pin', { pin }, token);
    return { phone, token, refreshToken, reg, id: reg.body.data.user.id as string };
  }

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL,
      DB_SSL: 'false',
      NODE_ENV: 'development',
      JWT_SECRET: process.env.JWT_SECRET || 'e'.repeat(64),
      JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || 'f'.repeat(64),
      OTP_BYPASS_ENABLED: 'false',
      OTP_PROVIDER: 'backend',
    });
    db = await import('../../src/config/database');
    otp = await import('../../src/services/otpStore.service');
    pinAuth = await import('../../src/config/pinAuth');
    const auth = (await import('../../src/routes/auth.routes')).default;
    const notifications = (await import('../../src/routes/notification.routes')).default;
    const { errorHandler } = await import('../../src/middleware/errorHandler');
    app = express();
    app.use(express.json());
    app.use('/api/auth', auth);
    app.use('/api/notifications', notifications);
    app.use(errorHandler);
  });
  afterAll(async () => {
    await db.closePool();
  });

  it('a wrong code is refused on the code screen; the right one opens the next step', async () => {
    const phone = newPhone();
    await sendCode(phone, '482193');
    const wrong = await post('/auth/verify-otp', { phone, code: '000000', purpose: 'register' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.message).toMatch(/Invalid OTP/);
    const right = await post('/auth/verify-otp', { phone, code: '482193', purpose: 'register' });
    expect(right.status).toBe(200);
    expect(right.body.data.verificationToken).toEqual(expect.any(String));
  });

  it('sign-up still works when the customer needs longer than the code lives', async () => {
    const phone = newPhone();
    await sendCode(phone, '482193');
    const check = await post('/auth/verify-otp', { phone, code: '482193', purpose: 'register' });
    await db.query(`UPDATE otp_codes SET expires_at = NOW() - INTERVAL '1 minute' WHERE phone = $1`, [phone]);
    const reg = await post('/auth/verify-register', {
      phone, code: '482193', verificationToken: check.body.data.verificationToken, full_name: 'Sana Tariq',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.data.user.full_name).toBe('Sana Tariq');
  });

  it('apps installed before this change (code only) can still sign up and reset a PIN', async () => {
    const phone = newPhone();
    await sendCode(phone, '482193');
    expect((await post('/auth/verify-register', { phone, code: '482193', full_name: 'Old App' })).status).toBe(201);
    await sendCode(phone, '551122');
    expect((await post('/auth/reset-pin', { phone, code: '551122', newPin: '7391' })).status).toBe(200);
    expect((await post('/auth/verify-login', { phone, code: '551122' })).status).toBe(200);
  });

  it('a pass is only good for its own purpose and phone, never as a session', async () => {
    const a = await signUp();
    await sendCode(a.phone, '551122');
    const pass = (await post('/auth/verify-otp', { phone: a.phone, code: '551122', purpose: 'register' })).body.data.verificationToken;
    expect((await post('/auth/reset-pin', { phone: a.phone, verificationToken: pass, newPin: '7391' })).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${pass}`)).status).toBe(401);
    expect((await post('/auth/reset-pin', { phone: a.phone, verificationToken: a.token, newPin: '7391' })).status).toBe(401);
    // the phone in the pass wins over a different phone sent along with it
    const other = await signUp();
    await sendCode(a.phone, '551133');
    const mine = (await post('/auth/verify-otp', { phone: a.phone, code: '551133', purpose: 'reset_pin' })).body.data.verificationToken;
    await post('/auth/reset-pin', { phone: other.phone, verificationToken: mine, newPin: '7391' });
    expect((await post('/auth/verify-pin', { phone: other.phone, pin: '4826' })).status).toBe(200);
    expect((await post('/auth/verify-pin', { phone: a.phone, pin: '7391' })).status).toBe(200);
  });

  it('forgot PIN: the pass sets the PIN once, and old sessions end', async () => {
    const c = await signUp();
    await db.query(`UPDATE users SET pin_set_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [c.id]);
    await sendCode(c.phone, '551122');
    const pass = (await post('/auth/verify-otp', { phone: c.phone, code: '551122', purpose: 'reset_pin' })).body.data.verificationToken;
    await new Promise((r) => setTimeout(r, 2100)); // the pass counts whole seconds
    expect((await post('/auth/reset-pin', { phone: c.phone, verificationToken: pass, newPin: '7391' })).status).toBe(200);
    expect((await post('/auth/reset-pin', { phone: c.phone, verificationToken: pass, newPin: '1593' })).status).toBe(401);
    expect((await post('/auth/verify-pin', { phone: c.phone, pin: '7391' })).status).toBe(200);
    expect((await post('/auth/refresh', { refreshToken: c.refreshToken })).status).toBe(401);
  });

  it('one lost database connection never turns a correct PIN into a wrong one, nor "has a PIN" into "send a code"', async () => {
    const c = await signUp();
    pinAuth.resetPinColumnsCache(); // = the server has just started
    // The probe fails once, as it does while the database wakes up.
    const spy = jest.spyOn(db, 'query').mockImplementationOnce(async () => { throw new Error('Connection terminated unexpectedly'); });
    const during = await request(app).get('/api/auth/pin-status').query({ phone: c.phone });
    expect(during.status).toBe(503); // "try again", not hasPin:false
    spy.mockRestore();
    const after = await request(app).get('/api/auth/pin-status').query({ phone: c.phone });
    expect(after.body.data).toEqual({ exists: true, hasPin: true });
    expect((await post('/auth/verify-pin', { phone: c.phone, pin: '4826' })).status).toBe(200);
  });

  it('a failed PIN check costs no try; wrong PINs say how many are left, then how long to wait', async () => {
    const c = await signUp();
    const realQuery = db.query;
    const spy = jest.spyOn(db, 'query').mockImplementation(async (...a: unknown[]) => {
      if (String(a[0]).includes('pin_hash, role')) throw new Error('timeout');
      return realQuery(...a);
    });
    const unavailable = await post('/auth/verify-pin', { phone: c.phone, pin: '4826' });
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.message).toMatch(/Your PIN is fine/);
    spy.mockRestore();
    for (const left of [4, 3, 2]) {
      const r = await post('/auth/verify-pin', { phone: c.phone, pin: '9999' });
      expect(r.status).toBe(401);
      expect(r.body.message).toContain(`${left} tries left`);
    }
    expect((await post('/auth/verify-pin', { phone: c.phone, pin: '9999' })).body.message).toContain('1 try left');
    const locked = await post('/auth/verify-pin', { phone: c.phone, pin: '9999' });
    expect(locked.status).toBe(429);
    expect(locked.body.message).toMatch(/try again in 15 minutes/);
    // an unknown number is told exactly the same
    const unknown = newPhone();
    expect((await post('/auth/verify-pin', { phone: unknown, pin: '9999' })).body.message).toContain('4 tries left');
  });

  it('a code sign-in says whether the account has a PIN (so the app can offer to choose one)', async () => {
    const phone = newPhone();
    await sendCode(phone, '482193');
    await post('/auth/verify-register', { phone, code: '482193', full_name: 'No Pin' });
    await sendCode(phone, '551122');
    expect((await post('/auth/verify-login', { phone, code: '551122' })).body.data.hasPin).toBe(false);
    const c = await signUp();
    await sendCode(c.phone, '551122');
    expect((await post('/auth/verify-login', { phone: c.phone, code: '551122' })).body.data.hasPin).toBe(true);
  });

  it('an empty name can no longer wipe the saved one', async () => {
    const c = await signUp('Ali Raza');
    const put = (body: object) => request(app).put('/api/auth/profile').set('Authorization', `Bearer ${c.token}`).send(body);
    expect((await put({ full_name: '', email: `a${Date.now()}@example.com` })).status).toBe(400);
    expect((await row(c.phone)).full_name).toBe('Ali Raza');
    expect((await put({ full_name: '  Ali Raza Khan ' })).status).toBe(200);
    expect((await row(c.phone)).full_name).toBe('Ali Raza Khan');
  });

  it('one phone, one customer: the push token moves to who signs in and goes at sign-out', async () => {
    const pushToken = `ExponentPushToken[shared-${Date.now()}]`;
    const first = await signUp('First');
    const second = await signUp('Second');
    await post('/notifications/register', { token: pushToken }, first.token);
    expect((await row(first.phone)).device_tokens).toEqual([pushToken]);
    await post('/notifications/register', { token: pushToken }, second.token);
    expect((await row(first.phone)).device_tokens).toEqual([]);
    expect((await row(second.phone)).device_tokens).toEqual([pushToken]);
    // the access token has run out: the refresh token alone still signs out properly
    await post('/auth/logout', { refreshToken: second.refreshToken, pushToken });
    expect((await row(second.phone)).device_tokens).toEqual([]);
  });

  it('Change PIN: a wrong current PIN is counted and locked like a wrong sign-in, and never signs out (401)', async () => {
    const c = await signUp();
    const change = (current: string) => post('/auth/set-pin', { pin: '7391', current_pin: current }, c.token);
    expect((await post('/auth/set-pin', { pin: '7391' }, c.token)).status).toBe(400); // no PIN sent: not a try
    for (const left of ['4 tries', '3 tries', '2 tries', '1 try']) {
      const r = await change('9999');
      expect(r.status).toBe(403);
      expect(r.body.message).toBe(`Current PIN is incorrect. (${left} left)`);
    }
    const locked = await change('9999');
    expect(locked.status).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await change('4826')).status).toBe(429); // the right one waits too
    expect((await post('/auth/verify-pin', { phone: c.phone, pin: '4826' })).status).toBe(429); // one count for both
    expect((await row(c.phone)).pin_hash).toBeTruthy();

    // a right current PIN clears the count
    const d = await signUp();
    for (let i = 0; i < 4; i++) await post('/auth/set-pin', { pin: '7391', current_pin: '9999' }, d.token);
    expect((await post('/auth/set-pin', { pin: '7391', current_pin: '4826' }, d.token)).status).toBe(200);
    expect((await post('/auth/verify-pin', { phone: d.phone, pin: '9999' })).body.message).toContain('4 tries left');
  });

  it('deleting without sending a PIN is not a wrong try', async () => {
    const c = await signUp();
    for (let i = 0; i < 6; i++) expect((await post('/auth/delete-account', {}, c.token)).status).toBe(400);
    expect((await post('/auth/verify-pin', { phone: c.phone, pin: '4826' })).status).toBe(200);
  });

  it('a new PIN (changed or forgotten) stops the notifications of every phone; the phone in use comes back', async () => {
    const mine = 'ExponentPushToken[mine]';
    const other = 'ExponentPushToken[other]';
    for (const how of ['change', 'forgot'] as const) {
      const c = await signUp();
      await db.query(`UPDATE users SET device_tokens = $2, pin_set_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [c.id, [mine, other]]);
      await new Promise((r) => setTimeout(r, 5100)); // register allows 5 s between the clocks
      if (how === 'change') {
        expect((await post('/auth/set-pin', { pin: '7391', current_pin: '4826' }, c.token)).status).toBe(200);
      } else {
        await sendCode(c.phone, '551122');
        expect((await post('/auth/reset-pin', { phone: c.phone, code: '551122', newPin: '7391' })).status).toBe(200);
      }
      expect((await row(c.phone)).device_tokens ?? []).toEqual([]);
      // The other phone's old access token lives on for some minutes: it may
      // not put itself back, and it cannot renew the session either.
      expect((await post('/notifications/register', { token: other }, c.token)).status).toBe(401);
      expect((await post('/auth/refresh', { refreshToken: c.refreshToken })).status).toBe(401);
      const again = await post('/auth/verify-pin', { phone: c.phone, pin: '7391' });
      expect((await post('/notifications/register', { token: mine }, again.body.data.tokens.accessToken)).status).toBe(200);
      expect((await row(c.phone)).device_tokens).toEqual([mine]);
    }
  });

  it('choosing a FIRST PIN leaves the phone on the list', async () => {
    const phone = newPhone();
    await sendCode(phone, '482193');
    const reg = await post('/auth/verify-register', { phone, code: '482193', full_name: 'New Here' });
    const token = reg.body.data.tokens.accessToken as string;
    await post('/notifications/register', { token: 'ExponentPushToken[first]' }, token);
    await post('/auth/set-pin', { pin: '4826' }, token);
    expect((await row(phone)).device_tokens).toEqual(['ExponentPushToken[first]']);
  });

  it('the lock table does not answer: "try again" (503), no free try, the lock stays, the right PIN is not blamed', async () => {
    const c = await signUp();
    const realQuery = db.query;
    const breakLockTable = () => jest.spyOn(db, 'query').mockImplementation(async (...a: unknown[]) => {
      if (/^SELECT entry FROM auth_lockouts/.test(String(a[0]))) throw new Error('timeout');
      return realQuery(...a);
    });
    let spy = breakLockTable();
    for (const pin of ['4826', '9999']) {
      const r = await post('/auth/verify-pin', { phone: c.phone, pin });
      expect(r.status).toBe(503);
      expect(r.body.message).toMatch(/try again/);
    }
    expect((await post('/auth/set-pin', { pin: '7391', current_pin: '4826' }, c.token)).status).toBe(503);
    spy.mockRestore();
    expect((await post('/auth/verify-pin', { phone: c.phone, pin: '9999' })).body.message).toContain('4 tries left');

    for (let i = 0; i < 4; i++) await post('/auth/verify-pin', { phone: c.phone, pin: '9999' });
    spy = breakLockTable();
    expect((await post('/auth/verify-pin', { phone: c.phone, pin: '9999' })).status).toBe(503);
    spy.mockRestore();
    expect((await post('/auth/verify-pin', { phone: c.phone, pin: '4826' })).status).toBe(429); // still locked
  });
});
