// ============================================================================
// PHONE VERIFICATION PASS — "this code was right", for the next step
// ----------------------------------------------------------------------------
// Sign-up and "forgot PIN" take two screens: the one-time code, then the name
// or the new PIN. The code used to be checked only on the SECOND screen, so a
// wrong code was reported one page too late. Now /auth/verify-otp checks it on
// the code screen and hands back this short-lived signed pass; the next step
// presents the pass instead of the code.
//
//  • bound to one phone number and one purpose (a sign-up pass cannot reset a
//    PIN), valid 15 minutes — a real code dies after 5, and typing a name must
//    not race with it;
//  • signed with its own key, so it is never accepted as a session token and a
//    session token is never accepted here.
// ============================================================================

import crypto from 'crypto';
import jwt from 'jsonwebtoken';

export type VerificationPurpose = 'register' | 'reset_pin';

export const VERIFICATION_PASS_SECONDS = 15 * 60;

function passKey(): string {
  const secret = process.env.JWT_SECRET || 'dev-only-phone-verification-key';
  return crypto.createHash('sha256').update(`freshbazar-phone-verification:${secret}`).digest('hex');
}

export function issueVerificationPass(phone: string, purpose: VerificationPurpose): string {
  return jwt.sign({ phone, purpose, type: 'phone_verification' }, passKey(), {
    algorithm: 'HS256',
    expiresIn: VERIFICATION_PASS_SECONDS,
    jwtid: crypto.randomUUID(),
  });
}

/** The verified phone and when it was verified, or null (forged / expired / other purpose). */
export function readVerificationPass(
  pass: string,
  purpose: VerificationPurpose
): { phone: string; verifiedAt: Date } | null {
  try {
    const p = jwt.verify(pass, passKey(), { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (p.type !== 'phone_verification' || p.purpose !== purpose || typeof p.phone !== 'string') return null;
    return { phone: p.phone, verifiedAt: new Date((p.iat ?? 0) * 1000) };
  } catch {
    return null;
  }
}
