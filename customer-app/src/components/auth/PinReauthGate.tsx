import { asCaughtError } from '@/lib/caughtError';
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { MaterialIcons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { RootStackParamList } from '@app-types';
import { COLORS, SPACING, BORDER_RADIUS } from '@utils/constants';
import PinInput from '@components/auth/PinInput';
import { Button } from '@components/common/Button';
import { FormError } from '@components/auth/FormError';
import { useAuthStore } from '@store';
import { authService } from '@services/auth.service';
import { maskPhone, PIN_STALE_MS } from '@/lib/phoneStorage';
import { e164ToLocalPk } from '@/lib/phoneAutoFill';

interface Props {
  thresholdMs?: number;
  children: React.ReactNode;
}

export const PinReauthGate: React.FC<Props> = ({ thresholdMs = PIN_STALE_MS, children }) => {
  const rootNavigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { user, isAuthenticated, pinVerifiedAt, verifyWithPin, sendOtp } = useAuthStore();
  const [pin, setPin] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [error, setError] = useState('');
  /** The server says this account has no PIN: there is nothing to ask for. */
  const [noPin, setNoPin] = useState(false);
  const [stale, setStale] = useState(() => {
    if (!pinVerifiedAt) return true;
    return Date.now() - pinVerifiedAt > thresholdMs;
  });

  useEffect(() => {
    if (!pinVerifiedAt) {
      setStale(true);
      return;
    }
    setStale(Date.now() - pinVerifiedAt > thresholdMs);
  }, [pinVerifiedAt, thresholdMs]);

  // "Skip for now" on Set PIN, or an account from before PINs: asking for a PIN
  // that does not exist locked the customer out of checkout. Offline the PIN is
  // asked as before.
  const askingPhone = isAuthenticated && stale ? user?.phone : undefined;
  useEffect(() => {
    setNoPin(false);
    if (!askingPhone) return;
    let cancelled = false;
    authService
      .pinStatus(askingPhone)
      .then((status) => {
        if (!cancelled) setNoPin(status.data?.exists === true && status.data.hasPin === false);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [askingPhone]);

  const handleVerify = async (entered: string) => {
    if (!user?.phone) {
      setError('Session error. Please log in again.');
      return;
    }
    setIsVerifying(true);
    setError('');
    try {
      await verifyWithPin(user.phone, entered);
      setStale(false);
      setPin('');
      Toast.show({ type: 'success', text1: 'Verified' });
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setError(err.message || 'Wrong PIN. Please try again.');
      setPin('');
    } finally {
      setIsVerifying(false);
    }
  };

  /** Code → a NEW PIN → back here (the new PIN also opens this page). */
  const handleForgotPin = async (phone: string) => {
    setError('');
    setIsVerifying(true);
    try {
      const { channel } = await sendOtp(phone);
      rootNavigation.navigate('Auth', {
        screen: 'OTP',
        params: { phone, userExists: true, purpose: 'resetPin', channel },
      });
    } catch (errCaught: unknown) {
      setError(asCaughtError(errCaught).message || 'Could not send the code. Please try again.');
    } finally {
      setIsVerifying(false);
    }
  };

  // Guests are NOT bounced to a login screen — they stay on checkout and sign
  // in via the inline CheckoutAuthPanel (website parity).
  if (!isAuthenticated || !user?.phone) {
    return <>{children}</>;
  }

  if (!stale) {
    return <>{children}</>;
  }

  // The sign-in screens work with 03XXXXXXXXX.
  const localPhone = e164ToLocalPk(user.phone) ?? user.phone;

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.card}>
        <View style={styles.iconBox}>
          <MaterialIcons name="verified-user" size={32} color={COLORS.primary700} />
        </View>
        <Text style={styles.title}>Welcome back</Text>
        <Text style={styles.subtitle}>
          {noPin ? 'Your account has no PIN yet. Choose one to continue.' : 'Enter your 4-digit PIN to continue'}
        </Text>
        <Text style={styles.phone}>{maskPhone(user.phone)}</Text>
        {noPin ? (
          <Button
            title="Set your PIN"
            size="large"
            onPress={() => rootNavigation.navigate('Auth', { screen: 'SetPin', params: { phone: localPhone } })}
          />
        ) : (
          <>
            <PinInput value={pin} onChange={setPin} onComplete={handleVerify} disabled={isVerifying} hasError={!!error} />
            <FormError message={error} />
            <TouchableOpacity style={styles.linkBtn} onPress={() => void handleForgotPin(localPhone)} disabled={isVerifying}>
              <Text style={styles.linkText}>Forgot PIN? Set a new one with a code</Text>
            </TouchableOpacity>
          </>
        )}
        {isVerifying && (
          <View style={styles.verifyingRow}>
            <ActivityIndicator size="small" color={COLORS.primary600} />
            <Text style={styles.verifyingText}>Please wait…</Text>
          </View>
        )}
        <TouchableOpacity
          style={styles.linkBtn}
          onPress={() => rootNavigation.navigate('Auth', { screen: 'Login', params: { redirect: 'CartFlow', another: true } })}
        >
          <Text style={styles.linkText}>Login with another number</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.primary50,
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  loaderWrap: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: BORDER_RADIUS.xxl,
    padding: SPACING.xl,
    borderWidth: 1,
    borderColor: COLORS.gray100,
    alignItems: 'center',
  },
  iconBox: {
    width: 56,
    height: 56,
    borderRadius: BORDER_RADIUS.xl,
    backgroundColor: COLORS.primary100,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  title: { fontSize: 18, fontWeight: '700', color: COLORS.gray900 },
  subtitle: { fontSize: 14, color: COLORS.gray500, marginTop: 4, textAlign: 'center' },
  phone: { fontSize: 15, fontWeight: '600', color: COLORS.gray800, marginVertical: SPACING.md },
  verifyingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: SPACING.md },
  verifyingText: { color: COLORS.primary600, fontSize: 14 },
  linkBtn: { marginTop: SPACING.lg },
  linkText: { color: COLORS.primary600, fontWeight: '600', fontSize: 14 },
});

export default PinReauthGate;
