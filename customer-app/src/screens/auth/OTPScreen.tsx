import { asCaughtError } from '@/lib/caughtError';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TouchableOpacity,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialIcons } from '@expo/vector-icons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { AuthStackParamList, RootStackParamList } from '@app-types';
import { COLORS, SPACING } from '@utils/constants';
import { Button, LoadingOverlay } from '@components';
import AuthShell from '@components/auth/AuthShell';
import OtpInput from '@components/auth/OtpInput';
import { FormError } from '@components/auth/FormError';
import { authService } from '@services/auth.service';
import { useAuthStore } from '@store';
import { formatPhoneNumber } from '@utils/helpers';
import { isOtpBypassEnabled, otpBypassHint } from '@utils/otpBypass';
import { finishAuthRedirect } from '@utils/authRedirect';
import { setLastPhone } from '@/lib/phoneStorage';
import { startSmsOtpListener } from '@/lib/phoneAutoFill';

type OTPScreenProps = NativeStackScreenProps<AuthStackParamList, 'OTP'>;

const channelLabel = (channel?: 'whatsapp' | 'sms') =>
  channel === 'whatsapp' ? 'WhatsApp' : 'SMS';

export const OTPScreen: React.FC<OTPScreenProps> = ({ route, navigation }) => {
  const { phone, purpose, redirect, userName } = route.params;
  const rootNavigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [otp, setOtp] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [timer, setTimer] = useState(60);
  const [channel, setChannel] = useState<'whatsapp' | 'sms' | undefined>(route.params.channel);
  const { verifyOTP, isLoading } = useAuthStore();

  const finishLogin = useCallback(() => {
    finishAuthRedirect(rootNavigation, redirect);
  }, [redirect, rootNavigation]);

  useEffect(() => {
    if (timer > 0) {
      const interval = setInterval(() => {
        setTimer((prev) => prev - 1);
      }, 1000);
      return () => clearInterval(interval);
    }
  }, [timer]);

  // Android zero-tap: SMS Retriever hands us the arriving OTP SMS (thanks to
  // the app hash the backend appends) — fill and verify without any typing.
  // No-op on iOS/Expo Go; there the keyboard's oneTimeCode suggestion covers it.
  useEffect(() => {
    if (isOtpBypassEnabled()) return;
    const stop = startSmsOtpListener((code) => {
      setOtp(code);
      setError('');
      handleVerify(code);
    });
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleVerify = async (fullOtp?: string) => {
    const code = fullOtp || otp;

    if (code.length !== 6) {
      setError('Please enter the complete 6-digit code');
      return;
    }

    setError('');
    try {
      const isSignUp = route.params.userExists === false;
      if (isSignUp || purpose === 'resetPin') {
        // The code is checked HERE: a wrong one used to be reported only on
        // the next page, after the name or the new PIN had been typed.
        setChecking(true);
        const verificationToken = await authService.checkOtpCode(phone, code, isSignUp ? 'register' : 'reset_pin');
        if (isSignUp) {
          navigation.replace('Register', { phone, code, verificationToken, redirect });
        } else {
          navigation.replace('Login', {
            phone,
            initialStep: 'newPin',
            resetCode: code,
            verificationToken,
            redirect,
          });
        }
        return;
      }

      const { hasPin } = (await verifyOTP(phone, code)) ?? {};
      await setLastPhone(phone);
      // Without a PIN every sign-in would need a code again: choose one now.
      if (hasPin === false) navigation.replace('SetPin', { phone, redirect });
      else finishLogin();
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setError(err.message || 'Invalid OTP. Please try again.');
      setOtp('');
    } finally {
      setChecking(false);
    }
  };

  const handleResend = (channelOverride?: 'whatsapp' | 'sms') => {
    setTimer(60);
    setOtp('');
    setError('');
    const { sendOtp } = useAuthStore.getState();
    sendOtp(phone, channelOverride)
      .then((result) => {
        if (result.channel) setChannel(result.channel);
      })
      .catch((err: any) => {
        setError(err?.message || 'Failed to resend the code');
        setTimer(0);
      });
  };

  const isResetPin = purpose === 'resetPin';

  return (
    <SafeAreaView style={styles.container}>
      <LoadingOverlay visible={isLoading || checking} message="Verifying..." />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.keyboardView}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >
          <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backButton}>
            <MaterialIcons name="arrow-back" size={24} color={COLORS.gray700} />
          </TouchableOpacity>

          <AuthShell
            title="Verify OTP"
            subtitle={
              isOtpBypassEnabled() ? (
                otpBypassHint()
              ) : isResetPin ? (
                `Verify OTP to reset your PIN for ${formatPhoneNumber(phone)}`
              ) : (
                `OTP sent to ${formatPhoneNumber(phone)} via ${channelLabel(channel)}`
              )
            }
          >
            {userName ? (
              <Text style={styles.greeting}>Hi, {userName}!</Text>
            ) : null}

            <OtpInput
              value={otp}
              onChange={(next) => {
                setOtp(next);
                if (next) setError('');
              }}
              onComplete={(code) => handleVerify(code)}
              disabled={isLoading || checking}
              hasError={!!error}
            />

            <FormError message={error} />
            <View style={styles.errorSpacer} />

            <Button
              title={isResetPin ? 'Verify OTP' : 'Verify & Login'}
              onPress={() => handleVerify()}
              disabled={otp.length !== 6 || isLoading || checking}
              size="large"
            />

            <View style={styles.resendContainer}>
              {timer > 0 ? (
                <Text style={styles.timerText}>
                  Resend OTP in <Text style={styles.timer}>{timer}s</Text>
                </Text>
              ) : (
                <>
                  <TouchableOpacity onPress={() => handleResend()}>
                    <Text style={styles.resendText}>Resend OTP</Text>
                  </TouchableOpacity>
                  {channel === 'whatsapp' && (
                    <TouchableOpacity onPress={() => handleResend('sms')} style={styles.smsFallbackBtn}>
                      <Text style={styles.smsFallbackText}>WhatsApp not received? Send via SMS</Text>
                    </TouchableOpacity>
                  )}
                </>
              )}
            </View>

            <TouchableOpacity
              style={styles.changeNumberBtn}
              onPress={() => navigation.navigate('Login', { redirect })}
            >
              <MaterialIcons name="arrow-back" size={16} color={COLORS.gray500} />
              <Text style={styles.changeNumberText}>Change number</Text>
            </TouchableOpacity>
          </AuthShell>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.primary50 },
  keyboardView: { flex: 1 },
  scrollContent: { padding: SPACING.lg, paddingTop: SPACING.xl, paddingBottom: SPACING.xl },
  backButton: { marginBottom: SPACING.sm },
  greeting: {
    textAlign: 'center',
    color: COLORS.primary600,
    fontWeight: '600',
    marginBottom: SPACING.md,
  },
  errorSpacer: { height: SPACING.lg },
  resendContainer: { alignItems: 'center', marginTop: SPACING.lg },
  timerText: { fontSize: 14, color: COLORS.gray500 },
  timer: { fontWeight: '600', color: COLORS.primary },
  resendText: { fontSize: 14, fontWeight: '600', color: COLORS.primary },
  smsFallbackBtn: { marginTop: SPACING.md },
  smsFallbackText: { fontSize: 13, color: COLORS.gray500, textDecorationLine: 'underline' },
  changeNumberBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    marginTop: SPACING.lg,
  },
  changeNumberText: { fontSize: 14, color: COLORS.gray500 },
});

export default OTPScreen;
