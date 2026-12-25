import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  KeyboardAvoidingView,
  ScrollView,
  TouchableOpacity,
  Linking,
  useWindowDimensions,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useAuthStore } from '../../store/authStore';
import { passwordResetService } from '../../services/passwordReset.service';
import type { AuthStackParamList } from '../../types';
import { useT } from '../../i18n';
import { useKeyboardOpen } from '../../hooks/useKeyboardOpen';
import Button from '../../components/Button';
import { BrandLogo } from '../../components/BrandLogo';
import { Banner } from '../../components/ui';
import { colors, radius, spacing, typography, shadow, TOUCH_TARGET } from '../../theme';
import { isValidPhoneNumber } from '../../utils/helpers';
import { APP_VERSION, RIDER_APPLY_URL, PRIVACY_POLICY_URL, TERMS_URL } from '../../utils/constants';

// The navigator passes these; a bare <LoginScreen /> (tests) works without them.
type Props = Partial<NativeStackScreenProps<AuthStackParamList, 'Login'>>;

const LoginScreen: React.FC<Props> = ({ navigation, route }) => {
  const { t } = useT();
  // "Forgot password?" is offered only while the server can send a real
  // one-time code (WhatsApp / SMS). Until that service is switched on the
  // link stays hidden and the rider is told to contact the office, as before.
  const [canResetByCode, setCanResetByCode] = useState(false);
  useEffect(() => {
    let alive = true;
    passwordResetService.isAvailable().then((yes) => {
      if (alive) setCanResetByCode(yes);
    });
    return () => {
      alive = false;
    };
  }, []);
  const notice = route?.params?.notice;
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [phoneError, setPhoneError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const { height } = useWindowDimensions();
  const typing = useKeyboardOpen();
  const passwordRef = useRef<TextInput>(null);

  const { login, isLoading, error, clearError, sessionEndReason, clearSessionEndReason } = useAuthStore();

  // Clear field errors as the rider types.
  useEffect(() => {
    setPhoneError('');
  }, [phone]);
  useEffect(() => {
    setPasswordError('');
  }, [password]);
  useEffect(() => {
    if (error) clearError();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, password]);

  const validate = (): boolean => {
    let ok = true;
    if (!phone.trim()) {
      setPhoneError(t('auth.phoneRequired'));
      ok = false;
    } else if (!isValidPhoneNumber(phone)) {
      setPhoneError(t('auth.phoneInvalid'));
      ok = false;
    }
    if (!password) {
      setPasswordError(t('auth.passwordRequired'));
      ok = false;
    } else if (password.length < 6) {
      setPasswordError(t('auth.passwordShort'));
      ok = false;
    }
    return ok;
  };

  const handleLogin = async () => {
    if (!validate()) return;
    try {
      // Backend normalises 03xx… / 92xx… itself — send digits only.
      await login({ phone: phone.replace(/\D/g, ''), password });
    } catch {
      // Error is surfaced from the store below.
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <KeyboardAvoidingView behavior="padding" style={styles.flex}>
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled" bounces={false}>
          <View style={[styles.hero, typing && styles.heroSmall]}>
            <BrandLogo height={typing ? 40 : height < 700 ? 72 : 96} />
            {/* While typing, the fields and the button need the room. */}
            {typing ? null : (
              <>
                <Text style={styles.heroTitle}>{t('auth.title')}</Text>
                <Text style={styles.heroSubtitle}>{t('auth.subtitle')}</Text>
              </>
            )}
          </View>

          <View style={styles.form}>
            {typing ? null : (
              <>
                <Text style={styles.welcome}>{t('auth.welcome')}</Text>
                <Text style={styles.instruction}>{t('auth.instruction')}</Text>
              </>
            )}

            {sessionEndReason ? (
              <Banner
                tone="warning"
                icon="account-alert-outline"
                message={sessionEndReason}
                onDismiss={clearSessionEndReason}
                style={styles.banner}
              />
            ) : null}
            {notice && !error ? (
              <Banner
                tone="success"
                icon="check-circle-outline"
                message={notice}
                onDismiss={() => navigation?.setParams({ notice: undefined })}
                style={styles.banner}
              />
            ) : null}
            {error ? <Banner tone="danger" icon="alert-circle-outline" title={t('auth.errorTitle')} message={error} style={styles.banner} /> : null}

            <View style={styles.field}>
              <Text style={styles.label}>{t('auth.phone')}</Text>
              <View style={[styles.inputWrap, phoneError ? styles.inputError : null]}>
                <MaterialCommunityIcons name="phone-outline" size={22} color={colors.gray500} />
                <TextInput
                  style={styles.input}
                  placeholder={t('auth.phonePlaceholder')}
                  placeholderTextColor={colors.gray400}
                  keyboardType="phone-pad"
                  textContentType="telephoneNumber"
                  autoComplete="tel"
                  value={phone}
                  onChangeText={setPhone}
                  maxLength={14}
                  returnKeyType="next"
                  onSubmitEditing={() => passwordRef.current?.focus()}
                  editable={!isLoading}
                  accessibilityLabel={t('auth.phone')}
                  testID="login-phone"
                />
              </View>
              {phoneError ? <Text style={styles.errorText}>{phoneError}</Text> : null}
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>{t('auth.password')}</Text>
              <View style={[styles.inputWrap, passwordError ? styles.inputError : null]}>
                <MaterialCommunityIcons name="lock-outline" size={22} color={colors.gray500} />
                <TextInput
                  ref={passwordRef}
                  style={styles.input}
                  placeholder={t('auth.passwordPlaceholder')}
                  placeholderTextColor={colors.gray400}
                  secureTextEntry={!showPassword}
                  textContentType="password"
                  autoComplete="password"
                  autoCapitalize="none"
                  value={password}
                  onChangeText={setPassword}
                  returnKeyType="go"
                  onSubmitEditing={handleLogin}
                  editable={!isLoading}
                  accessibilityLabel={t('auth.password')}
                  testID="login-password"
                />
                <TouchableOpacity
                  onPress={() => setShowPassword((v) => !v)}
                  style={styles.eye}
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                >
                  <MaterialCommunityIcons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={22} color={colors.gray500} />
                </TouchableOpacity>
              </View>
              {passwordError ? <Text style={styles.errorText}>{passwordError}</Text> : null}
              {canResetByCode && navigation ? (
                <TouchableOpacity
                  onPress={() => navigation.navigate('ForgotPassword', { phone })}
                  accessibilityRole="link"
                  style={styles.forgotLink}
                  testID="login-forgot"
                >
                  <Text style={styles.forgotText}>{t('auth.forgot')}</Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <Button
              title={isLoading ? t('auth.loggingIn') : t('auth.login')}
              onPress={handleLogin}
              size="large"
              fullWidth
              loading={isLoading}
              icon="login"
              style={styles.submit}
              testID="login-submit"
            />

            <Text style={styles.help}>{t('auth.help')}</Text>
            {/* Public path in: the app is not staff-only (App Store 3.2) —
                anyone can apply on the website and gets an account once
                the office approves. */}
            <TouchableOpacity
              onPress={() => Linking.openURL(RIDER_APPLY_URL).catch(() => undefined)}
              accessibilityRole="link"
              style={styles.applyLink}
              testID="login-apply"
            >
              <Text style={styles.applyText}>{t('auth.apply')}</Text>
            </TouchableOpacity>
          </View>

          {/* The privacy policy is reachable before sign-in too (store rule for
              an app that collects location). */}
          <View style={styles.legalRow}>
            <TouchableOpacity onPress={() => Linking.openURL(PRIVACY_POLICY_URL).catch(() => undefined)} accessibilityRole="link" style={styles.legalLink} testID="login-privacy">
              <Text style={styles.legalText}>{t('auth.privacy')}</Text>
            </TouchableOpacity>
            <Text style={styles.legalDot}>·</Text>
            <TouchableOpacity onPress={() => Linking.openURL(TERMS_URL).catch(() => undefined)} accessibilityRole="link" style={styles.legalLink} testID="login-terms">
              <Text style={styles.legalText}>{t('auth.terms')}</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.version}>{t('common.version', { version: APP_VERSION })}</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  applyLink: { marginTop: spacing.md, alignItems: 'center', paddingVertical: spacing.sm, minHeight: TOUCH_TARGET, justifyContent: 'center' },
  forgotLink: { alignSelf: 'flex-end', minHeight: TOUCH_TARGET, justifyContent: 'center', paddingLeft: spacing.md },
  forgotText: { fontSize: typography.size.sm, color: colors.primary, fontWeight: typography.weight.semibold },
  applyText: { fontSize: typography.size.sm, color: colors.primary, fontWeight: typography.weight.semibold, textAlign: 'center' },
  container: { flex: 1, backgroundColor: colors.gray900 },
  flex: { flex: 1 },
  scrollContent: { flexGrow: 1, justifyContent: 'center', padding: spacing.lg },
  hero: { alignItems: 'center', marginBottom: spacing.lg },
  heroSmall: { marginBottom: spacing.md },
  heroTitle: { textAlign: 'center', fontSize: typography.size.xxl, fontWeight: typography.weight.heavy, color: colors.white, marginTop: spacing.md },
  heroSubtitle: { textAlign: 'center', fontSize: typography.size.md, color: colors.gray300, marginTop: spacing.xs },
  form: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: spacing.lg,
    ...shadow.raised,
  },
  welcome: { fontSize: typography.size.xl, fontWeight: typography.weight.bold, color: colors.text },
  instruction: { fontSize: typography.size.sm, color: colors.textSecondary, marginTop: spacing.xs, marginBottom: spacing.lg, lineHeight: typography.size.sm * 1.5 },
  banner: { marginBottom: spacing.lg },
  field: { marginBottom: spacing.lg },
  label: { fontSize: typography.size.sm, fontWeight: typography.weight.semibold, color: colors.text, marginBottom: spacing.xs },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.gray50,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    minHeight: TOUCH_TARGET + 4,
    gap: spacing.sm,
  },
  inputError: { borderColor: colors.danger, backgroundColor: colors.dangerSoft },
  input: { flex: 1, fontSize: typography.size.md, color: colors.text, paddingVertical: spacing.sm },
  eye: { padding: spacing.xs },
  errorText: { fontSize: typography.size.sm, color: colors.danger, marginTop: spacing.xs },
  submit: { marginTop: spacing.sm },
  help: { fontSize: typography.size.sm, color: colors.textMuted, textAlign: 'center', marginTop: spacing.lg },
  legalRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', marginTop: spacing.lg },
  legalLink: { minHeight: TOUCH_TARGET, justifyContent: 'center', paddingHorizontal: spacing.md },
  legalText: { fontSize: typography.size.sm, color: colors.gray300, textDecorationLine: 'underline' },
  legalDot: { color: colors.gray500 },
  version: { textAlign: 'center', fontSize: typography.size.xs, color: colors.gray500, marginTop: spacing.sm },
});

export default LoginScreen;
