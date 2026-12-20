// A40 (round 9): the OTP send gate on a REAL database. "Check limits" and
// "save the code" used to be seconds apart (the SMS call in between), so ten
// requests for one number at the same moment all passed and each sent an SMS.
/* eslint-disable @typescript-eslint/no-explicit-any */
const DATABASE_URL = process.env.E2E_DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;

suite('OTP send gate on a real database (A40)', () => {
  let otp: any;
  let db: any;
  const phone = () => `+92399${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 10)}`;

  beforeAll(async () => {
    process.env.DATABASE_URL = DATABASE_URL;
    process.env.DB_SSL = 'false';
    db = await import('../../src/config/database');
    otp = await import('../../src/services/otpStore.service');
    await otp.ensureOtpTable();
  });
  afterAll(async () => {
    await db.closePool();
  });

  it('10 requests at once for one number → exactly one gets a slot', async () => {
    const p = phone();
    const results = await Promise.all(Array.from({ length: 10 }, () => otp.reserveOtpSend(p, '10.99.0.1')));
    expect(results.filter((r: any) => r.allowed)).toHaveLength(1);
    expect(results.filter((r: any) => !r.allowed && r.retryAfterSec > 0)).toHaveLength(9);
  });

  it('a failed send gives the slot back (no cooldown, no quota used)', async () => {
    const p = phone();
    const first = await otp.reserveOtpSend(p, null);
    expect(first.allowed).toBe(true);
    await otp.cancelOtpSend(first.reservationId);
    expect((await otp.reserveOtpSend(p, null)).allowed).toBe(true);
  });

  it('a reserved slot cannot be verified until the code is stored, then it can', async () => {
    const p = phone();
    const slot = await otp.reserveOtpSend(p, null);
    expect((await otp.verifyStoredOtp(p, '123456')).success).toBe(false);
    await otp.completeOtpSend(slot.reservationId, p, '654321', 'sms');
    expect((await otp.verifyStoredOtp(p, '654321')).success).toBe(true);
  });

  // S3 (8 Dec 2026): the code was compared first and a miss counted after, so
  // guesses sent together were ALL compared while each saw "0 tries used"
  // (proved live: 300 parallel guesses → signed in). Now only 5 are compared.
  it('30 wrong guesses at once: exactly 5 are compared, then even the right code is refused', async () => {
    const p = phone();
    await otp.persistOtp(p, '482913', 'sms', null);
    const guesses = Array.from({ length: 30 }, (_, i) => String(100000 + i));
    const results = await Promise.all(guesses.map((g) => otp.verifyStoredOtp(p, g)));
    const compared = results.filter((r: any) => /Invalid OTP/.test(r.message)).length;
    const blocked = results.filter((r: any) => /Too many wrong attempts/.test(r.message)).length;
    expect({ compared, blocked }).toEqual({ compared: 5, blocked: 25 });

    const right = await otp.verifyStoredOtp(p, '482913');
    expect(right).toEqual({ success: false, message: expect.stringMatching(/Too many wrong attempts/) });
    const row = await db.query('SELECT attempts FROM otp_codes WHERE phone = $1', [p]);
    expect(Number(row.rows[0].attempts)).toBe(5);
  });

  // S7: a copy of otp_codes alone no longer gives the code away.
  it('the stored hash is keyed — not the plain sha256 of phone:code', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const crypto = require('crypto');
    const p = phone();
    await otp.persistOtp(p, '482913', 'sms', null);
    const row = await db.query('SELECT code_hash FROM otp_codes WHERE phone = $1', [p]);
    expect(row.rows[0].code_hash).not.toBe(crypto.createHash('sha256').update(`${p}:482913`).digest('hex'));
    expect(otp.otpCodeMatches(p, '482913', row.rows[0].code_hash)).toBe(true);
  });
});
