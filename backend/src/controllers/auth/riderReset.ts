// ============================================================================
// RIDER PASSWORD RESET BY ONE-TIME CODE (WhatsApp first, SMS fallback)
// ----------------------------------------------------------------------------
// A rider who forgot his password proves he holds the phone with a code we
// send (the same sender + store as the customer OTP) and sets a new password,
// instead of calling the office.
//
// It exists ONLY while real codes are being sent: OTP_PROVIDER=backend with a
// WhatsApp or SMS channel configured, and OTP bypass off. With bypass on the
// "code" is a fixed, publicly known number — it would let anyone take over a
// rider account — so there the feature is simply off and the rider app does
// not show the link (GET /rider/auth-options).
// ============================================================================

import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../../config/database';
import { asyncHandler } from '../../middleware';
import { successResponse, errorResponse } from '../../utils/response';
import { normalizePhoneNumber } from '../../utils/validators';
import { getOtpMode, OTP_RESEND_COOLDOWN_SECONDS, OTP_TTL_SECONDS } from '../../config/otpProvider';
import {
  ensureOtpTable,
  reserveOtpSend,
  completeOtpSend,
  cancelOtpSend,
  generateOtpCode,
  verifyStoredOtp,
  burnOtpCodes,
} from '../../services/otpStore.service';
import { deliverOtp, isSmsConfigured, isWhatsAppConfigured } from '../../services/otpSender.service';
import { revokeAllUserRefreshTokens } from '../../services/refreshToken.service';
import { clearPinFailures, passwordLockKey } from '../../config/pinLockout';
import { hasOrderStatusHistory } from '../../config/controlsSchema';
import { emitRiderEventToAdmins } from '../../config/socket';
import logger from '../../utils/logger';
import { SALT_ROUNDS } from './shared';

const NOT_AVAILABLE =
  'Password reset by code is not available yet. Please ask the Fresh Bazar office to reset your password.';
// One answer whether or not the number belongs to a rider — the endpoint must
// not tell a stranger which phone numbers are rider accounts.
const CODE_SENT = 'If this number belongs to a rider account, a code has been sent to it.';
const REQUEST_SENT = 'If this number belongs to a rider account, the office has been told.';
const BAD_CODE = 'The code is wrong or has expired. Please request a new one.';

/** True only when a real one-time code can be delivered (never in bypass). */
export function riderCodeResetAvailable(): boolean {
  return getOtpMode() === 'backend' && (isWhatsAppConfigured() || isSmsConfigured());
}

async function findVerifiedRider(phone: string): Promise<{ id: string } | null> {
  const result = await query(
    `SELECT u.id
       FROM users u
       JOIN riders r ON u.id = r.user_id AND r.deleted_at IS NULL
      WHERE u.phone = $1 AND u.role = 'rider' AND u.deleted_at IS NULL
        AND u.status = 'active' AND r.verification_status = 'verified'`,
    [phone]
  );
  return result.rows[0] ? { id: result.rows[0].id } : null;
}

// GET /api/rider/auth-options — what the rider app's sign-in screen may offer.
export const riderAuthOptions = asyncHandler(async (_req: Request, res: Response) => {
  successResponse(
    res,
    { passwordResetByCode: riderCodeResetAvailable(), passwordResetByOffice: true },
    'Rider sign-in options'
  );
});

// POST /api/rider/forgot-password/request   { phone }
// Without codes: the rider asks the office for a new password. This changes no
// password and signs nobody out — it only puts a mark on the rider in the admin
// panel, where a person who may manage riders sets a new one and tells him. The
// office must call the rider's SAVED number: anyone can type a phone number here.
export const riderForgotPasswordRequest = asyncHandler(async (req: Request, res: Response) => {
  const normalizedPhone = normalizePhoneNumber((req.body as { phone: string }).phone);
  // One mark and one alert per rider in 10 minutes, however often he taps.
  const marked = await query(
    `UPDATE riders r SET password_reset_requested_at = NOW()
       FROM users u
      WHERE u.id = r.user_id AND u.phone = $1 AND u.role = 'rider'
        AND u.deleted_at IS NULL AND r.deleted_at IS NULL
        AND r.verification_status <> 'rejected'
        AND (r.password_reset_requested_at IS NULL OR r.password_reset_requested_at < NOW() - INTERVAL '10 minutes')
      RETURNING r.id, u.full_name`,
    [normalizedPhone]
  );
  const rider = marked.rows[0];
  if (rider) {
    emitRiderEventToAdmins(rider.id, 'rider:password_request', {
      riderId: rider.id,
      riderName: rider.full_name,
      message: `${rider.full_name || 'A rider'} forgot the password and asks for a new one. Call the saved number, then set it in Riders.`,
    });
    logger.info('Rider asked the office for a new password', { riderId: rider.id });
  }
  successResponse(res, { ok: true }, REQUEST_SENT);
});

// POST /api/rider/forgot-password/start   { phone, channel? }
export const riderForgotPasswordStart = asyncHandler(async (req: Request, res: Response) => {
  if (!riderCodeResetAvailable()) {
    return errorResponse(res, NOT_AVAILABLE, 503);
  }

  const { phone, channel } = req.body as { phone: string; channel?: 'whatsapp' | 'sms' };
  const normalizedPhone = normalizePhoneNumber(phone);
  const answer = {
    phone: normalizedPhone,
    expiresInSec: OTP_TTL_SECONDS,
    resendInSec: OTP_RESEND_COOLDOWN_SECONDS,
  };

  const rider = await findVerifiedRider(normalizedPhone);
  if (!rider) {
    logger.info('Rider password reset asked for a number that is not a rider', { phone: normalizedPhone });
    return successResponse(res, answer, CODE_SENT);
  }

  if (!(await ensureOtpTable())) {
    return errorResponse(res, 'Verification is temporarily unavailable. Please try again.', 503);
  }

  // Same anti-pumping gate as the customer OTP (cooldown + hourly caps). A
  // request inside the cooldown gets the same quiet answer: the code already
  // sent is still valid, and the answer never reveals that a rider exists.
  const gate = await reserveOtpSend(normalizedPhone, req.ip || null, channel || 'sms');
  if (!gate.allowed) {
    return successResponse(res, answer, CODE_SENT);
  }

  const code = generateOtpCode();
  const delivery = await deliverOtp(normalizedPhone, code, channel);
  if (!delivery.ok) {
    await cancelOtpSend(gate.reservationId!);
    logger.error('Rider password reset: code delivery failed on every channel', {
      phone: normalizedPhone,
      error: delivery.error,
    });
    return errorResponse(res, 'Could not send the code right now. Please try again.', 502);
  }

  await completeOtpSend(gate.reservationId!, normalizedPhone, code, delivery.channel);
  logger.info('Rider password reset code sent', { userId: rider.id, channel: delivery.channel });
  successResponse(res, answer, CODE_SENT);
});

// POST /api/rider/forgot-password/reset   { phone, code, newPassword }
export const riderForgotPasswordReset = asyncHandler(async (req: Request, res: Response) => {
  if (!riderCodeResetAvailable()) {
    return errorResponse(res, NOT_AVAILABLE, 503);
  }

  const { phone, code, newPassword } = req.body as { phone: string; code: string; newPassword: string };
  const normalizedPhone = normalizePhoneNumber(phone);

  // The code is checked first (each try is counted — 5 per code), so a wrong
  // code and "not a rider" are indistinguishable from outside.
  const verified = await verifyStoredOtp(normalizedPhone, code);
  if (!verified.success) {
    return errorResponse(res, BAD_CODE, 400);
  }

  const rider = await findVerifiedRider(normalizedPhone);
  if (!rider) {
    return errorResponse(res, BAD_CODE, 400);
  }

  const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
  const updated = await query(
    `UPDATE users SET password_hash = $1, updated_at = NOW()
      WHERE id = $2 AND role = 'rider' AND status = 'active' AND deleted_at IS NULL
      RETURNING id`,
    [passwordHash, rider.id]
  );
  if (updated.rows.length === 0) {
    return errorResponse(res, BAD_CODE, 400);
  }

  // The code changed a password: it must not work a second time (a verified
  // code otherwise stays usable for a short grace window).
  await burnOtpCodes(normalizedPhone);

  // Whoever knew the old password is signed out everywhere, and a lock left by
  // earlier wrong guesses no longer keeps the rider out.
  await revokeAllUserRefreshTokens(rider.id);
  await clearPinFailures(passwordLockKey('rider', normalizedPhone));
  if (await hasOrderStatusHistory()) {
    await query('UPDATE riders SET password_reset_requested_at = NULL WHERE user_id = $1', [rider.id]);
  }

  logger.info('Rider password reset by one-time code', { userId: rider.id });
  successResponse(res, { ok: true }, 'Password changed. Please sign in with your new password.');
});
