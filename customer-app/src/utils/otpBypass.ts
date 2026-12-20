// ============================================================================
// OTP MODE ON THE DEVICE
// ----------------------------------------------------------------------------
// The server decides how a phone number is verified and says so in every
// /auth/send-otp answer:
//   bypass   a fixed code, nothing is sent (temporary, while testing)
//   backend  a real code on WhatsApp, SMS as a fallback
// The app follows that answer, so the day the server switches to real
// WhatsApp / SMS codes every installed app follows at once — no new build.
// Before the first answer the build-time flag EXPO_PUBLIC_OTP_BYPASS is used.
// ============================================================================

let serverSaysBypass: boolean | null = null;

/** Remember what the server said about how codes work right now. */
export function noteServerOtpMode(data: { otpBypass?: boolean; mode?: string } | null | undefined): void {
  if (!data) return;
  if (typeof data.otpBypass !== 'boolean' && typeof data.mode !== 'string') return;
  serverSaysBypass = data.otpBypass === true || data.mode === 'bypass';
}

/** Test helper: forget the server's answer. */
export function resetServerOtpMode(): void {
  serverSaysBypass = null;
}

export function isOtpBypassEnabled(): boolean {
  if (serverSaysBypass !== null) return serverSaysBypass;
  return process.env.EXPO_PUBLIC_OTP_BYPASS === 'true';
}

/**
 * True only when THIS build was made with the bypass flag (it then also knows
 * the fixed code). A build that merely heard "bypass" from the server must not
 * judge a code itself — the server may use a different fixed code.
 */
export function isBuildTimeOtpBypass(): boolean {
  return process.env.EXPO_PUBLIC_OTP_BYPASS === 'true';
}

export function getOtpBypassCode(): string {
  return process.env.EXPO_PUBLIC_OTP_BYPASS_CODE || '123789';
}

export function isValidOtpBypassCode(code: string): boolean {
  return code === getOtpBypassCode();
}

export function otpBypassHint(): string {
  return `Temporary dev OTP: ${getOtpBypassCode()}`;
}
