// The server says how phone numbers are verified (fixed test code vs real
// WhatsApp / SMS codes); the app follows it without a new build (Dec 2026).
import {
  isOtpBypassEnabled,
  isBuildTimeOtpBypass,
  noteServerOtpMode,
  resetServerOtpMode,
  otpBypassHint,
} from '@utils/otpBypass';

const saved = process.env.EXPO_PUBLIC_OTP_BYPASS;

afterEach(() => {
  resetServerOtpMode();
  if (saved === undefined) delete process.env.EXPO_PUBLIC_OTP_BYPASS;
  else process.env.EXPO_PUBLIC_OTP_BYPASS = saved;
});

describe('OTP mode on the device', () => {
  it('before the server has answered, the build flag decides', () => {
    delete process.env.EXPO_PUBLIC_OTP_BYPASS;
    expect(isOtpBypassEnabled()).toBe(false);
    process.env.EXPO_PUBLIC_OTP_BYPASS = 'true';
    expect(isOtpBypassEnabled()).toBe(true);
  });

  it('a store build (no flag) shows the test-code hint while the server is in bypass', () => {
    delete process.env.EXPO_PUBLIC_OTP_BYPASS;
    noteServerOtpMode({ otpBypass: true, mode: 'bypass' });
    expect(isOtpBypassEnabled()).toBe(true);
    expect(otpBypassHint()).toContain('123789');
    // …but it never judges the code itself — the server may use another one
    expect(isBuildTimeOtpBypass()).toBe(false);
  });

  it('the day the server sends real codes (WhatsApp / SMS) the hint is gone — even in a build made with the flag', () => {
    process.env.EXPO_PUBLIC_OTP_BYPASS = 'true';
    noteServerOtpMode({ otpBypass: false, mode: 'backend' });
    expect(isOtpBypassEnabled()).toBe(false);
  });

  it('an answer that says nothing about the mode changes nothing', () => {
    process.env.EXPO_PUBLIC_OTP_BYPASS = 'true';
    noteServerOtpMode(undefined);
    noteServerOtpMode({});
    expect(isOtpBypassEnabled()).toBe(true);
  });
});
