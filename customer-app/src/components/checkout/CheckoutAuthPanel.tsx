import { asCaughtError } from '@/lib/caughtError';
import { navigateRoot } from '@/navigation/navigationUtils';
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ActivityIndicator } from 'react-native';
import Toast from 'react-native-toast-message';
import { MaterialIcons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '@utils/constants';
import { useAuthStore } from '@store';
import { isWeakPin, WEAK_PIN_MESSAGE } from '@/lib/pinStrength';
import { authService } from '@services/auth.service';
import { isOtpBypassEnabled, otpBypassHint } from '@/utils/otpBypass';
import { getLastPhone, isPinPhone, maskPhone, rememberPinPhone, setLastPhone } from '@/lib/phoneStorage';
import { FormError } from '@components/auth/FormError';
import { getDevicePhoneNumber, startSmsOtpListener } from '@/lib/phoneAutoFill';

type Step = 'phone' | 'pin' | 'otp' | 'register';

const PHONE_RE = /^03[0-9]{9}$/;

/**
 * Inline login / sign-up shown at the TOP of the checkout page for guests —
 * mirrors the website's CheckoutAuthPanel so a guest NEVER leaves checkout to a
 * separate login screen. The moment they sign in, the parent re-renders the
 * real checkout (isAuthenticated flips true).
 */
export const CheckoutAuthPanel: React.FC = () => {
  const { sendOtp, verifyWithPin, verifyOTP, register, setPin: savePin } = useAuthStore();

  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [normalizedPhone, setNormalizedPhone] = useState('');
  const [userName, setUserName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [pin, setPin] = useState('');
  const [otp, setOtp] = useState('');
  const [otpPurpose, setOtpPurpose] = useState<'login' | 'register'>('login');
  const [otpChannel, setOtpChannel] = useState<'whatsapp' | 'sms' | undefined>(undefined);
  const verifiedCodeRef = useRef('');
  const verificationTokenRef = useRef<string | undefined>(undefined);
  /** Why this step was refused — stays on the step until the next try. */
  const [stepError, setStepError] = useState('');

  const [regName, setRegName] = useState('');
  const [regPin, setRegPin] = useState('');

  useEffect(() => {
    getLastPhone().then(async (saved) => {
      if (saved) {
        setPhone(saved);
        // Signed in here with a PIN before → straight to the PIN.
        if (await isPinPhone(saved)) {
          setNormalizedPhone(saved);
          setStep('pin');
        }
        return;
      }
      // Android: no remembered number — offer the SIM number via Google's
      // Phone Number Hint sheet (no-op on iOS/Expo Go).
      getDevicePhoneNumber().then((detected) => {
        if (detected) setPhone(detected);
      });
    });
  }, []);

  // Android zero-tap: auto-read the arriving OTP SMS while the OTP step shows.
  useEffect(() => {
    if (step !== 'otp' || isOtpBypassEnabled()) return;
    const stop = startSmsOtpListener((code) => {
      setOtp(code);
      submitOtp(code);
    });
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const isSignupSide = step === 'otp' ? otpPurpose === 'register' : step === 'register';

  const startOtp = async (
    value: string,
    purpose: 'login' | 'register',
    channel?: 'whatsapp' | 'sms'
  ) => {
    setStepError('');
    const result = await sendOtp(value, channel);
    setOtpChannel(result.channel);
    setOtpPurpose(purpose);
    setOtp('');
    setStep('otp');
    if (isOtpBypassEnabled()) {
      Toast.show({ type: 'info', text1: otpBypassHint(), visibilityTime: 5000 });
    } else {
      Toast.show({
        type: 'success',
        text1: result.channel === 'whatsapp' ? 'Code sent on WhatsApp' : 'OTP sent via SMS',
      });
    }
  };

  /** "Forgot PIN" / "send by SMS": a refusal used to go unseen — the tap just did nothing. */
  const requestCode = async (purpose: 'login' | 'register', channel?: 'whatsapp' | 'sms') => {
    setLoading(true);
    try {
      await startOtp(normalizedPhone || phone, purpose, channel);
    } catch (errCaught: unknown) {
      setStepError(asCaughtError(errCaught).message || 'Could not send the code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  /**
   * Forgot PIN: code → a NEW PIN → back here. (Signing in by code alone left
   * the forgotten PIN in place, so the next sign-in failed again.)
   */
  const forgotPin = async () => {
    const number = normalizedPhone || phone;
    setStepError('');
    setLoading(true);
    try {
      const result = await sendOtp(number);
      navigateRoot('Auth', {
        screen: 'OTP',
        params: { phone: number, userExists: true, userName, purpose: 'resetPin', channel: result.channel },
      });
    } catch (errCaught: unknown) {
      setStepError(asCaughtError(errCaught).message || 'Could not send the code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const submitPhone = async () => {
    setStepError('');
    const value = phone.trim();
    if (!PHONE_RE.test(value)) {
      Toast.show({ type: 'error', text1: 'Enter a valid number (03XXXXXXXXX)' });
      return;
    }
    setLoading(true);
    try {
      const res = await authService.pinStatus(value);
      const status = res.data;
      setNormalizedPhone(value);
      setUserName(status?.fullName || null);
      if (status?.exists && status.hasPin) {
        setPin('');
        setStep('pin');
      } else if (status?.exists && !status.hasPin) {
        await startOtp(value, 'login');
      } else {
        await startOtp(value, 'register');
      }
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setStepError(err?.message || 'Could not start sign-in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const submitPin = async (pinArg?: string) => {
    // Explicit arg avoids the stale-closure state on auto-submit.
    const pinValue = pinArg ?? pin;
    if (pinValue.length !== 4 || loading) return;
    setLoading(true);
    setStepError('');
    try {
      await verifyWithPin(normalizedPhone || phone, pinValue);
      await rememberPinPhone(normalizedPhone || phone);
      Toast.show({ type: 'success', text1: 'Signed in!' });
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setStepError(err?.message || 'Wrong PIN. Please try again.');
      setPin('');
    } finally {
      setLoading(false);
    }
  };

  const submitOtp = async (otpArg?: string) => {
    // Explicit arg avoids the stale-closure state on auto-submit / zero-tap.
    const code = otpArg ?? otp;
    if (code.length !== 6 || loading) return;
    setLoading(true);
    setStepError('');
    try {
      if (otpPurpose === 'register') {
        // Checked here, not after the name and PIN have been typed.
        verificationTokenRef.current = await authService.checkOtpCode(normalizedPhone || phone, code, 'register');
        verifiedCodeRef.current = code;
        setRegName('');
        setRegPin('');
        setStep('register');
        Toast.show({ type: 'success', text1: 'Phone verified! Name + PIN to finish.' });
      } else {
        await verifyOTP(normalizedPhone || phone, code);
        await setLastPhone(normalizedPhone || phone);
        Toast.show({ type: 'success', text1: 'Signed in!' });
      }
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setStepError(err?.message || 'Invalid OTP. Please try again.');
      setOtp('');
    } finally {
      setLoading(false);
    }
  };

  const submitRegister = async () => {
    if (regName.trim().length < 2) {
      setStepError('Please enter your name');
      return;
    }
    if (regPin.length !== 4) {
      setStepError('Choose a 4-digit PIN');
      return;
    }
    // Before the account exists (B33): a refused PIN used to leave the new
    // account without one.
    if (isWeakPin(regPin)) {
      setStepError(WEAK_PIN_MESSAGE);
      return;
    }
    setLoading(true);
    setStepError('');
    try {
      await register(
        normalizedPhone || phone,
        verifiedCodeRef.current,
        regName.trim(),
        undefined,
        undefined,
        verificationTokenRef.current
      );
      await savePin(regPin);
      await rememberPinPhone(normalizedPhone || phone);
      Toast.show({ type: 'success', text1: 'Account ready — signed in!' });
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setStepError(err?.message || 'Could not finish sign-up. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const backToPhone = () => {
    setStep('phone');
    setPin('');
    setOtp('');
    setStepError('');
    setOtpPurpose('login');
  };

  return (
    <View style={styles.card}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerIcon}>
          <MaterialIcons
            name={isSignupSide ? 'person-add' : 'verified-user'}
            size={20}
            color={COLORS.primary600}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>
            {isSignupSide ? 'Create your account' : 'Sign in to continue'}
          </Text>
          <Text style={styles.subtitle}>
            {isSignupSide ? 'Quick sign-up — then place your order' : 'Login or sign up to place your order'}
          </Text>
        </View>
      </View>

      {step === 'phone' && (
        <View style={styles.form}>
          <Text style={styles.label}>Mobile number</Text>
          <TextInput
            style={styles.input}
            placeholder="03XX-XXXXXXX"
            keyboardType="number-pad"
            value={phone}
            onChangeText={(t) => setPhone(t.replace(/\D/g, '').slice(0, 11))}
            maxLength={11}
            textContentType="telephoneNumber"
            autoComplete="tel"
          />
          <FormError message={stepError} />
          <PrimaryButton label="Continue" loading={loading} onPress={() => void submitPhone()} />
          <Text style={styles.hint}>
            New here? Bas apna number daalein — hum OTP se verify karke PIN set karwa denge.
          </Text>
        </View>
      )}

      {step === 'pin' && (
        <View style={styles.form}>
          <Text style={styles.centerNote}>
            {userName ? `Welcome back, ${userName}. ` : ''}Enter your 4-digit PIN for{' '}
            {maskPhone(normalizedPhone || phone)}
          </Text>
          <TextInput
            style={styles.codeInput}
            placeholder="••••"
            keyboardType="number-pad"
            secureTextEntry
            value={pin}
            onChangeText={(t) => {
              const v = t.replace(/\D/g, '').slice(0, 4);
              setPin(v);
              if (v.length === 4) setTimeout(() => submitPin(v), 50);
            }}
            maxLength={4}
            autoFocus
          />
          <FormError message={stepError} />
          <PrimaryButton label="Sign in" loading={loading} onPress={() => void submitPin()} />
          <TouchableOpacity onPress={() => void forgotPin()} disabled={loading}>
            <Text style={styles.linkText}>Forgot PIN? Set a new one with a code</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={backToPhone} disabled={loading}>
            <Text style={styles.mutedLink}>Use a different number</Text>
          </TouchableOpacity>
        </View>
      )}

      {step === 'otp' && (
        <View style={styles.form}>
          <View style={styles.otpNote}>
            <Text style={styles.otpNoteText}>
              {isOtpBypassEnabled()
                ? otpBypassHint()
                : `6-digit code ${otpChannel === 'whatsapp' ? 'WhatsApp' : 'SMS'} par bheja gaya hai ${normalizedPhone || phone} ko.`}
            </Text>
          </View>
          <TextInput
            style={styles.codeInput}
            placeholder="••••••"
            keyboardType="number-pad"
            value={otp}
            onChangeText={(t) => {
              const v = t.replace(/\D/g, '').slice(0, 6);
              setOtp(v);
              if (v.length === 6) setTimeout(() => submitOtp(v), 50);
            }}
            maxLength={6}
            textContentType="oneTimeCode"
            autoComplete="sms-otp"
            autoFocus
          />
          <FormError message={stepError} />
          <PrimaryButton
            label={otpPurpose === 'register' ? 'Verify number' : 'Verify & sign in'}
            loading={loading}
            onPress={() => submitOtp()}
          />
          {otpChannel === 'whatsapp' && (
            <TouchableOpacity
              onPress={() => void requestCode(otpPurpose, 'sms')}
              disabled={loading}
            >
              <Text style={styles.mutedLink}>WhatsApp not received? Send via SMS</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={backToPhone} disabled={loading}>
            <Text style={styles.mutedLink}>← Change number</Text>
          </TouchableOpacity>
        </View>
      )}

      {step === 'register' && (
        <View style={styles.form}>
          <View style={[styles.otpNote, styles.regNote]}>
            <Text style={[styles.otpNoteText, { color: '#166534' }]}>
              Number verified. Naam aur 4-digit PIN chunein — agli baar isi PIN se login (OTP nahi).
            </Text>
          </View>
          <Text style={styles.label}>Full name</Text>
          <TextInput
            style={styles.input}
            placeholder="Enter your name"
            value={regName}
            onChangeText={setRegName}
            autoFocus
          />
          <Text style={styles.label}>Choose a 4-digit PIN</Text>
          <TextInput
            style={styles.codeInput}
            placeholder="••••"
            keyboardType="number-pad"
            secureTextEntry
            value={regPin}
            onChangeText={(t) => setRegPin(t.replace(/\D/g, '').slice(0, 4))}
            maxLength={4}
          />
          <FormError message={stepError} />
          <PrimaryButton label="Create account & continue" loading={loading} onPress={submitRegister} />
          <TouchableOpacity onPress={backToPhone} disabled={loading}>
            <Text style={styles.mutedLink}>← Start over</Text>
          </TouchableOpacity>
        </View>
      )}

      <View style={styles.footer}>
        <MaterialIcons name="phone" size={13} color={COLORS.gray400} />
        <Text style={styles.footerText}>Your number is only used to secure your orders</Text>
      </View>
    </View>
  );
};

const PrimaryButton: React.FC<{ label: string; loading?: boolean; onPress: () => void }> = ({
  label,
  loading,
  onPress,
}) => (
  <TouchableOpacity style={styles.primaryBtn} onPress={onPress} disabled={loading} activeOpacity={0.85}>
    {loading ? (
      <ActivityIndicator color={COLORS.white} />
    ) : (
      <>
        <Text style={styles.primaryBtnText}>{label}</Text>
        <MaterialIcons name="arrow-forward" size={18} color={COLORS.white} />
      </>
    )}
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.white,
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.lg,
    marginBottom: SPACING.lg,
    borderWidth: 1,
    borderColor: COLORS.primary100,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, marginBottom: SPACING.md },
  headerIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.primary100,
    justifyContent: 'center',
    alignItems: 'center',
  },
  title: { fontSize: 20, fontWeight: '600', color: COLORS.gray900 },
  subtitle: { fontSize: 13, color: COLORS.gray500, marginTop: 1 },
  form: { gap: SPACING.md },
  label: { fontSize: 13, fontWeight: '600', color: COLORS.gray700 },
  input: {
    borderWidth: 1,
    borderColor: COLORS.gray200,
    borderRadius: BORDER_RADIUS.lg,
    paddingHorizontal: SPACING.md,
    paddingVertical: 12,
    fontSize: 15,
    color: COLORS.gray900,
    backgroundColor: COLORS.gray50,
  },
  codeInput: {
    borderWidth: 2,
    borderColor: COLORS.gray200,
    borderRadius: BORDER_RADIUS.lg,
    paddingVertical: 12,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 10,
    textAlign: 'center',
    color: COLORS.gray900,
    backgroundColor: COLORS.gray50,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.primary600,
    paddingVertical: 14,
    borderRadius: BORDER_RADIUS.lg,
  },
  primaryBtnText: { color: COLORS.white, fontSize: 16, fontWeight: '700' },
  hint: { fontSize: 11, color: COLORS.gray500, textAlign: 'center' },
  centerNote: { fontSize: 13, color: COLORS.gray600, textAlign: 'center' },
  linkText: { fontSize: 13, color: COLORS.primary600, fontWeight: '600', textAlign: 'center' },
  mutedLink: { fontSize: 13, color: COLORS.gray500, textAlign: 'center' },
  otpNote: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#DBEAFE',
    borderRadius: BORDER_RADIUS.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
  },
  regNote: { backgroundColor: '#F0FDF4', borderColor: '#DCFCE7' },
  otpNoteText: { fontSize: 13, color: '#1E40AF' },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: SPACING.md,
  },
  footerText: { fontSize: 11, color: COLORS.gray400 },
});

export default CheckoutAuthPanel;
