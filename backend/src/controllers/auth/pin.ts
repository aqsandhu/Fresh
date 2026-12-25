// Customer PIN: status, set, verify, reset — moved from auth.controller.ts (W21: only the place changed, not the behaviour).

import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../../config/database';
import { issueTokenPair } from '../../utils/authTokens';
import { revokeAllUserRefreshTokens } from '../../services/refreshToken.service';
import { asyncHandler } from '../../middleware';
import { successResponse, errorResponse, unauthorizedResponse } from '../../utils/response';
import { normalizePhoneNumber } from '../../utils/validators';
import { verifyPhoneFromRequest } from '../../services/otp.service';
import { getPinStatusForPhone, ensurePinColumns, PIN_CHECK_UNAVAILABLE_MESSAGE } from '../../config/pinAuth';
import {
  pinAttemptFailed,
  clearPinFailures,
  reservePinAttempt,
  releasePinAttempt,
  PIN_FAIL_THRESHOLD,
} from '../../config/pinLockout';
import logger from '../../utils/logger';
import { isWeakPin, WEAK_PIN_MESSAGE } from '../../utils/pinStrength';
import { attachAuthCookies, authSuccess, PIN_BCRYPT_ROUNDS, DUMMY_PIN_HASH, staffSignInRefusal } from './shared';

/**
 * GET /api/auth/pin-status?phone=+92...
 * Lets the login UI decide whether to show "Enter PIN" or fall through to OTP.
 */
export const pinStatus = asyncHandler(async (req: Request, res: Response) => {
  const phone = (req.query.phone as string | undefined) || '';
  if (!phone) return errorResponse(res, 'phone is required', 400);

  let normalizedPhone: string;
  try {
    normalizedPhone = normalizePhoneNumber(phone);
  } catch {
    return errorResponse(res, 'Invalid phone number', 400);
  }

  const status = await getPinStatusForPhone(normalizedPhone);
  // SECURITY FIX: do NOT leak full_name to an unauthenticated caller. The
  // client only needs to know which auth flow to render.
  return successResponse(
    res,
    { exists: status.exists, hasPin: status.hasPin },
    'OK'
  );
});

/**
 * POST /api/auth/set-pin
 * Authenticated. Body: { pin, current_pin? }. Sets / replaces the user's
 * 4-digit PIN. Used right after OTP register (no current_pin) and from
 * Settings → Change PIN (current_pin required — proves account possession).
 * Every successful (re)set revokes all refresh tokens so a stolen session
 * dies with the old PIN.
 */
export const setPin = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user?.id) return unauthorizedResponse(res, 'Authentication required');
  // PIN login is a customer convenience — staff (admin / rider) sign in from their own panel / app.
  const staffRefusal = staffSignInRefusal(req.user.role);
  if (staffRefusal) {
    return errorResponse(res, staffRefusal, 403);
  }
  const { pin, current_pin: currentPin } = req.body as { pin: string; current_pin?: string };

  const pinReady = await ensurePinColumns();
  if (!pinReady) {
    return errorResponse(
      res,
      'PIN is not available yet. Database migration pending — please try again in a minute.',
      503
    );
  }

  // If a PIN already exists, changing it requires the CURRENT pin — otherwise
  // anyone holding a stolen access token could lock the owner out silently.
  const existing = await query(
    'SELECT phone, pin_hash FROM users WHERE id = $1 AND deleted_at IS NULL',
    [req.user.id]
  );
  if (existing.rows.length === 0) return unauthorizedResponse(res, 'User not found');
  const existingHash: string | null = existing.rows[0].pin_hash ?? null;
  if (existingHash) {
    if (!currentPin) {
      return errorResponse(res, 'Current PIN is required to change your PIN', 400);
    }
    // Counted like a sign-in try (same lock): with an open session on a found
    // phone the PIN could be guessed here without any limit.
    const ownPhone: string = existing.rows[0].phone;
    const lockState = await reservePinAttempt(ownPhone);
    if (!lockState.allowed) return pinLockedResponse(res, lockState.lockedUntil);
    if (!(await bcrypt.compare(currentPin, existingHash))) {
      const { lockedUntil, fails } = await pinAttemptFailed(ownPhone);
      logger.warn('PIN change refused: wrong current PIN', { userId: req.user.id, lockedUntil });
      if (lockedUntil) return pinLockedResponse(res, lockedUntil);
      // 403, not 401: the apps treat 401 as "session ended" and log out.
      return errorResponse(res, `Current PIN is incorrect.${triesLeft(fails)}`, 403);
    }
    await clearPinFailures(ownPhone);
  }

  if (isWeakPin(pin)) return errorResponse(res, WEAK_PIN_MESSAGE, 400); // B33
  const pinHash = await bcrypt.hash(pin, PIN_BCRYPT_ROUNDS);
  // Changing it also stops the phone notifications of every phone signed in
  // until now; a phone registers again when it signs in.
  const result = await query(
    `UPDATE users SET pin_hash = $1, pin_set_at = NOW(), updated_at = NOW()${existingHash ? ', device_tokens = NULL' : ''}
       WHERE id = $2 AND deleted_at IS NULL
     RETURNING id`,
    [pinHash, req.user.id]
  );
  if (result.rows.length === 0) return unauthorizedResponse(res, 'User not found');

  // CHANGING a PIN kills every other live session (they authenticated under
  // the old credential). The FIRST set happens seconds after registration —
  // revoking there logged brand-new users out as soon as their 15-minute
  // access token expired (website register + checkout sign-up).
  const sessionsRevoked = !!existingHash;
  if (sessionsRevoked) {
    await revokeAllUserRefreshTokens(req.user.id);
  }

  logger.info('PIN set', { userId: req.user.id, changed: !!existingHash });
  successResponse(res, { sessions_revoked: sessionsRevoked }, 'PIN saved');
});

/** "Try again in 15 minutes" — the customer must know how long the pause is. */
function pinLockedMessage(lockedUntil: number): string {
  const minutes = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 60000));
  const wait = minutes >= 120 ? `${Math.ceil(minutes / 60)} hours` : `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return `Too many wrong PIN attempts. Please try again in ${wait}, or tap "Forgot PIN" to set a new one.`;
}

function pinLockedResponse(res: Response, lockedUntil: number): void {
  res.setHeader('Retry-After', String(Math.ceil((lockedUntil - Date.now()) / 1000)));
  errorResponse(res, pinLockedMessage(lockedUntil), 429);
}

function triesLeft(fails: number): string {
  const left = PIN_FAIL_THRESHOLD - fails;
  return left <= 0 ? '' : ` (${left} ${left === 1 ? 'try' : 'tries'} left)`;
}

/** Same words for "no such account" and "wrong PIN" — the count is kept for unknown numbers too. */
const wrongPinMessage = (fails: number): string => `Wrong PIN. Please try again.${triesLeft(fails)}`;

/**
 * POST /api/auth/verify-pin
 * Body: { phone, pin }. Issues new JWT pair on success — same shape as
 * verifyLoginOtp so existing client code can swap one call for the other.
 *
 * Rate-limited at the route level to slow down brute-force attempts (5 / 15 min).
 */
export const verifyPin = asyncHandler(async (req: Request, res: Response) => {
  const { phone, pin } = req.body as { phone: string; pin: string };
  const normalizedPhone = normalizePhoneNumber(phone);

  // Per-account lockout takes priority over any per-IP limit.
  // B39: the attempt is reserved (counted) before the check — guesses sent
  // at the same moment cannot get past the lock.
  let lockState;
  try {
    lockState = await reservePinAttempt(normalizedPhone);
  } catch {
    // The count could not be read (already logged): nothing checked, nothing counted.
    return errorResponse(res, PIN_CHECK_UNAVAILABLE_MESSAGE, 503);
  }
  if (!lockState.allowed) return pinLockedResponse(res, lockState.lockedUntil);

  // The database could not be asked: that is not a wrong PIN. Give the counted
  // attempt back and say what happened.
  let result;
  try {
    if (!(await ensurePinColumns())) {
      await releasePinAttempt(normalizedPhone, lockState);
      return errorResponse(res, PIN_CHECK_UNAVAILABLE_MESSAGE, 503);
    }
    result = await query(
      `SELECT id, phone, full_name, email, pin_hash, role, status, is_phone_verified
         FROM users
        WHERE phone = $1 AND deleted_at IS NULL`,
      [normalizedPhone]
    );
  } catch (err) {
    logger.error('PIN check failed before the PIN was compared', { err });
    await releasePinAttempt(normalizedPhone, lockState);
    return errorResponse(res, PIN_CHECK_UNAVAILABLE_MESSAGE, 503);
  }

  if (result.rows.length === 0 || !result.rows[0].pin_hash) {
    // Same error for "no user" and "no PIN set" — prevents phone enumeration.
    // Run a dummy bcrypt compare so the response time doesn't reveal which
    // case it was (account-status enumeration via timing).
    await bcrypt.compare(pin, DUMMY_PIN_HASH).catch(() => undefined);
    // We still count a failure so attackers can't probe phones for free.
    const { fails, lockedUntil } = await pinAttemptFailed(normalizedPhone);
    if (lockedUntil) return pinLockedResponse(res, lockedUntil);
    return unauthorizedResponse(res, wrongPinMessage(fails));
  }

  const user = result.rows[0];

  // The PIN is checked FIRST. "Account is suspended" / "not available for
  // admin accounts" used to answer any phone number with any PIN — telling a
  // stranger whose number is an admin or a suspended customer.
  const valid = await bcrypt.compare(pin, user.pin_hash);
  if (!valid) {
    const { lockedUntil, fails } = await pinAttemptFailed(normalizedPhone);
    logger.warn('PIN verify failed', { userId: user.id, lockedUntil });
    if (lockedUntil) return pinLockedResponse(res, lockedUntil);
    return unauthorizedResponse(res, wrongPinMessage(fails));
  }

  // PIN login is a customer convenience — staff (admin / rider) sign in from their own panel / app.
  const staffRefusal = staffSignInRefusal(user.role);
  if (staffRefusal) {
    return errorResponse(res, staffRefusal, 403);
  }

  if (user.status !== 'active') {
    return errorResponse(res, 'Account is suspended. Please contact support.', 403);
  }

  // Successful login resets the failure counter.
  await clearPinFailures(normalizedPhone);

  const tokens = await issueTokenPair(user.id, user.phone, user.role);
  attachAuthCookies(res, tokens);

  await query(
    'UPDATE users SET last_login_at = NOW(), login_count = login_count + 1 WHERE id = $1',
    [user.id]
  );

  logger.info('PIN login OK', { userId: user.id });
  authSuccess(
    req,
    res,
    {
      user: {
        id: user.id,
        phone: user.phone,
        full_name: user.full_name,
        email: user.email,
        role: user.role,
        is_phone_verified: user.is_phone_verified,
      },
      tokens,
    },
    'Login successful'
  );
});

/**
 * POST /api/auth/reset-pin/confirm
 * Body: { idToken, newPin }. Caller has already done a Firebase OTP via the
 * normal sendOtp flow (so we know the phone owner consented). Verify the
 * Firebase ID token, then overwrite the PIN.
 *
 * No separate /reset-pin/init endpoint — the existing /auth/send-otp covers
 * that step (the client just navigates to the "forgot PIN" screen which
 * triggers send-otp + this confirm).
 */
export const resetPinConfirm = asyncHandler(async (req: Request, res: Response) => {
  const { newPin } = req.body as { newPin: string };
  // Check the new PIN BEFORE the code is verified: verifying uses the code up,
  // so a refused easy PIN used to force a new SMS (B33).
  if (isWeakPin(newPin)) return errorResponse(res, WEAK_PIN_MESSAGE, 400);

  const fbResult = await verifyPhoneFromRequest(req.body, 'reset_pin');
  if (!fbResult.success || !fbResult.phone) {
    return unauthorizedResponse(res, fbResult.message || 'Invalid verification token');
  }

  const normalizedPhone = normalizePhoneNumber(fbResult.phone);
  const userRow = await query(
    'SELECT id, role FROM users WHERE phone = $1 AND deleted_at IS NULL',
    [normalizedPhone]
  );
  if (userRow.rows.length === 0) {
    return errorResponse(res, 'No account found for this phone', 404);
  }
  // S1: a staff account has no customer PIN — the phone code must not set one.
  const staffRefusal = staffSignInRefusal(userRow.rows[0].role);
  if (staffRefusal) {
    return errorResponse(res, staffRefusal, 403);
  }

  const pinReady = await ensurePinColumns();
  if (!pinReady) {
    return errorResponse(res, 'PIN reset is not available yet. Please try again shortly.', 503);
  }

  const pinHash = await bcrypt.hash(newPin, PIN_BCRYPT_ROUNDS);
  // A pass from /auth/verify-otp sets a PIN once: it is refused when the PIN
  // was already changed after that code was checked (same second allowed — the
  // pass carries whole seconds).
  const updated = await query(
    `UPDATE users SET pin_hash = $1, pin_set_at = NOW(), updated_at = NOW(), device_tokens = NULL
      WHERE id = $2
        AND ($3::timestamptz IS NULL OR pin_set_at IS NULL OR pin_set_at < $3::timestamptz + INTERVAL '1 second')
      RETURNING id`,
    [pinHash, userRow.rows[0].id, fbResult.verifiedAt ?? null]
  );
  if (updated.rows.length === 0) {
    return unauthorizedResponse(res, 'Your verification has expired. Please request a new code.');
  }
  // Same as changing the PIN in Settings: whoever was signed in under the old
  // PIN is signed out (a forgotten PIN may be a stolen phone) and its phone
  // notifications stop (device_tokens above).
  await revokeAllUserRefreshTokens(userRow.rows[0].id);

  // After a successful OTP-backed reset, clear the brute-force counter.
  await clearPinFailures(normalizedPhone);

  logger.info('PIN reset via OTP', { userId: userRow.rows[0].id });
  successResponse(res, { ok: true }, 'PIN reset successfully');
});
