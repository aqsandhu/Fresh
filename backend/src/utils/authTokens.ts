import { generateTokenPair, generateAdminTokenPair, isAdminRole } from '../config/jwt';
import { UserRole } from '../types';
import {
  persistRefreshToken,
  revokeRefreshToken,
} from '../services/refreshToken.service';
import logger from './logger';
import { ApiError } from '../middleware/errorHandler';

/** What an admin account hears when it knocks on a customer / rider sign-in. */
export const ADMIN_USE_PANEL_MESSAGE = 'This number belongs to an admin account. Please sign in from the admin panel.';

/**
 * Customer / rider session. NEVER for an admin or super-admin account (S1,
 * 8 Dec 2026): those tokens come only from issueAdminTokenPair, after the
 * admin password AND the second step. This is the one place every customer
 * sign-in (OTP, password, PIN, PIN reset) goes through, so a forgotten
 * controller check can no longer hand out an admin session.
 */
export async function issueTokenPair(userId: string, phone: string, role: UserRole) {
  if (isAdminRole(role)) {
    logger.warn('Refused a customer-type session for an admin account', { userId });
    throw new ApiError(ADMIN_USE_PANEL_MESSAGE, 403);
  }
  const tokens = generateTokenPair(userId, phone, role);
  try {
    await persistRefreshToken(userId, tokens.refreshToken);
  } catch (err) {
    logger.error('Could not persist refresh token - run migration 13-refresh-tokens.sql', {
      err,
    });
    throw new ApiError('Could not start a durable session. Please try again shortly.', 503);
  }
  return tokens;
}

/** Admin panel session — only after the admin password + second step (adminLogin) or an admin refresh. */
export async function issueAdminTokenPair(userId: string, phone: string, role: UserRole) {
  const tokens = generateAdminTokenPair(userId, phone, role);
  try {
    // Persist with the ADMIN refresh TTL so expires_at matches the JWT.
    await persistRefreshToken(
      userId,
      tokens.refreshToken,
      process.env.ADMIN_JWT_REFRESH_EXPIRES_IN || '8h'
    );
  } catch (err) {
    logger.error('Could not persist admin refresh token - run migration 13-refresh-tokens.sql', {
      err,
    });
    throw new ApiError('Could not start a durable admin session. Please try again shortly.', 503);
  }
  return tokens;
}

/**
 * Swap a refresh token for a new pair. `adminSession` = the presented refresh
 * token itself came from the admin sign-in (`scope: 'admin'`).
 *
 * An admin account may only renew an ADMIN session: a refresh token without
 * the admin scope (one handed out by the customer sign-in before the S1 fix)
 * is refused, so it can never be turned into an admin session.
 */
export async function rotateRefreshToken(
  userId: string,
  phone: string,
  role: UserRole,
  previousRefreshToken: string,
  adminSession = false
) {
  if (isAdminRole(role) && !adminSession) {
    try {
      await revokeRefreshToken(previousRefreshToken);
    } catch (err) {
      logger.warn('Could not revoke a non-admin refresh token of an admin account', { err });
    }
    throw new ApiError(ADMIN_USE_PANEL_MESSAGE, 401);
  }
  try {
    await revokeRefreshToken(previousRefreshToken);
  } catch (err) {
    logger.warn('Could not revoke previous refresh token', { err });
  }
  // Admin sessions must rotate into ADMIN-length tokens (8h refresh by
  // default). Rotating an admin into the customer pair silently extended a
  // leaked admin refresh token to 7 days, defeating the shortened policy.
  if (isAdminRole(role)) {
    return issueAdminTokenPair(userId, phone, role);
  }
  return issueTokenPair(userId, phone, role);
}
