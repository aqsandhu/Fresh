import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  KeyboardAvoidingView,
  ScrollView,
  TouchableOpacity,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useT } from '../../i18n';
import { useKeyboardOpen } from '../../hooks/useKeyboardOpen';
import { BrandLogo } from '../../components/BrandLogo';
import Button from '../../components/Button';
import { Banner } from '../../components/ui';
import { colors, radius, spacing, typography, shadow, TOUCH_TARGET } from '../../theme';
import { isValidPhoneNumber } from '../../utils/helpers';
import { passwordResetService, CodeChannel } from '../../services/passwordReset.service';
import { getApiErrorMessage } from '../../services/api';
import type { AuthStackParamList } from '../../types';

type Props = NativeStackScreenProps<AuthStackParamList, 'ForgotPassword'>;

const MIN_PASSWORD = 8;

/**
 * Forgotten password, two steps on one screen:
 *   1. phone number → a 6-digit code is sent on WhatsApp (SMS as a fallback)
 *   2. the code + a new password → back to sign-in
 * While the server cannot send codes (byCode: false) — or when no code arrives —
 * the rider asks the office instead: a mark on him in the admin panel, and a
 * person there sets a new password and calls his saved number.
 * The server never says whether a number belongs to a rider, so step 2 opens
 * for any valid number; only the right code changes a password.
 */
const ForgotPasswordScreen: React.FC<Props> = ({ navigation, route }) => {
  const { t } = useT();
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [office, setOffice] = useState(route.params?.byCode === false);
  const [asked, setAsked] = useState(false);
  const [phone, setPhone] = useState(route.params?.phone || '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState<{ phone?: string; code?: string; password?: string; confirm?: string }>({});
  const [resendIn, setResendIn] = useState(0);
  const codeRef = useRef<TextInput>(null);

  const typing = useKeyboardOpen();

  const digits = phone.replace(/\D/g, '');

  // Resend countdown.
  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  const phoneOk = (): boolean => {
    setError('');
    const problem = !digits ? t('auth.phoneRequired') : !isValidPhoneNumber(phone) ? t('auth.phoneInvalid') : '';
    setFieldError(problem ? { phone: problem } : {});
    return !problem;
  };

  const askOffice = async () => {
    if (!phoneOk()) return;
    setBusy(true);
    try {
      await passwordResetService.askOffice(digits);
      setAsked(true);
    } catch (e) {
      setError(getApiErrorMessage(e, t('forgot.officeFailed')));
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async (channel?: CodeChannel) => {
    if (!phoneOk()) return;
    setBusy(true);
    try {
      const { resendInSec } = await passwordResetService.requestCode(digits, channel);
      setResendIn(resendInSec);
      setStep('code');
      setTimeout(() => codeRef.current?.focus(), 150);
    } catch (e) {
      setError(getApiErrorMessage(e, t('forgot.sendFailed')));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setError('');
    const errors: typeof fieldError = {};
    if (!/^\d{6}$/.test(code)) errors.code = t('forgot.codeInvalid');
    if (password.length < MIN_PASSWORD) errors.password = t('forgot.passwordShort', { count: MIN_PASSWORD });
    else if (password !== confirm) errors.confirm = t('forgot.passwordMismatch');
    setFieldError(errors);
    if (Object.keys(errors).length > 0) return;

    setBusy(true);
    try {
      await passwordResetService.resetPassword(digits, code, password);
      navigation.navigate('Login', { notice: t('forgot.done') });
    } catch (e) {
      setError(getApiErrorMessage(e, t('forgot.resetFailed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <KeyboardAvoidingView behavior="padding" style={styles.flex}>
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled" bounces={false}>
          {typing ? null : (
            <View style={styles.logo}>
              <BrandLogo height={64} />
            </View>
          )}
          <View style={styles.form}>
            <TouchableOpacity
              onPress={() => (step === 'code' ? setStep('phone') : navigation.goBack())}
              style={styles.back}
              accessibilityRole="button"
              accessibilityLabel={t('common.back')}
              testID="forgot-back"
            >
              <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
              <Text style={styles.backText}>{t('common.back')}</Text>
            </TouchableOpacity>

            <Text style={styles.title}>{t('forgot.title')}</Text>
            <Text style={styles.instruction}>
              {office
                ? asked
                  ? t('forgot.officeDone', { phone })
                  : t('forgot.officeStep')
                : step === 'phone'
                  ? t('forgot.phoneStep')
                  : t('forgot.codeStep', { phone })}
            </Text>

            {error ? <Banner tone="danger" icon="alert-circle-outline" message={error} style={styles.banner} /> : null}

            {office && asked ? (
              <Button
                title={t('auth.login')}
                onPress={() => navigation.navigate('Login')}
                size="large"
                fullWidth
                icon="login"
                testID="forgot-office-done"
              />
            ) : step === 'phone' ? (
              <>
                <View style={styles.field}>
                  <Text style={styles.label}>{t('auth.phone')}</Text>
                  <View style={[styles.inputWrap, fieldError.phone ? styles.inputError : null]}>
                    <MaterialCommunityIcons name="phone-outline" size={22} color={colors.gray500} />
                    <TextInput
                      style={styles.input}
                      placeholder={t('auth.phonePlaceholder')}
                      placeholderTextColor={colors.gray400}
                      keyboardType="phone-pad"
                      textContentType="telephoneNumber"
                      autoComplete="tel"
                      value={phone}
                      onChangeText={(v) => { setPhone(v); setFieldError({}); }}
                      maxLength={14}
                      returnKeyType="send"
                      onSubmitEditing={() => (office ? askOffice() : sendCode())}
                      editable={!busy}
                      accessibilityLabel={t('auth.phone')}
                      testID="forgot-phone"
                    />
                  </View>
                  {fieldError.phone ? <Text style={styles.errorText}>{fieldError.phone}</Text> : null}
                </View>
                <Button
                  title={busy ? t('forgot.sending') : office ? t('forgot.officeSend') : t('forgot.sendCode')}
                  onPress={() => (office ? askOffice() : sendCode())}
                  size="large"
                  fullWidth
                  loading={busy}
                  icon={office ? 'phone-in-talk-outline' : 'whatsapp'}
                  testID="forgot-send"
                />
              </>
            ) : (
              <>
                <View style={styles.field}>
                  <Text style={styles.label}>{t('forgot.code')}</Text>
                  <View style={[styles.inputWrap, fieldError.code ? styles.inputError : null]}>
                    <MaterialCommunityIcons name="message-processing-outline" size={22} color={colors.gray500} />
                    <TextInput
                      ref={codeRef}
                      style={[styles.input, styles.codeInput]}
                      placeholder="••••••"
                      placeholderTextColor={colors.gray400}
                      keyboardType="number-pad"
                      textContentType="oneTimeCode"
                      autoComplete="sms-otp"
                      value={code}
                      onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
                      maxLength={6}
                      editable={!busy}
                      accessibilityLabel={t('forgot.code')}
                      testID="forgot-code"
                    />
                  </View>
                  {fieldError.code ? <Text style={styles.errorText}>{fieldError.code}</Text> : null}
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>{t('forgot.newPassword')}</Text>
                  <View style={[styles.inputWrap, fieldError.password ? styles.inputError : null]}>
                    <MaterialCommunityIcons name="lock-outline" size={22} color={colors.gray500} />
                    <TextInput
                      style={styles.input}
                      placeholder={t('forgot.newPasswordPlaceholder', { count: MIN_PASSWORD })}
                      placeholderTextColor={colors.gray400}
                      secureTextEntry={!showPassword}
                      textContentType="newPassword"
                      autoComplete="password-new"
                      autoCapitalize="none"
                      value={password}
                      onChangeText={setPassword}
                      editable={!busy}
                      accessibilityLabel={t('forgot.newPassword')}
                      testID="forgot-password"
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
                  {fieldError.password ? <Text style={styles.errorText}>{fieldError.password}</Text> : null}
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>{t('forgot.confirmPassword')}</Text>
                  <View style={[styles.inputWrap, fieldError.confirm ? styles.inputError : null]}>
                    <MaterialCommunityIcons name="lock-check-outline" size={22} color={colors.gray500} />
                    <TextInput
                      style={styles.input}
                      placeholder={t('forgot.confirmPasswordPlaceholder')}
                      placeholderTextColor={colors.gray400}
                      secureTextEntry={!showPassword}
                      textContentType="newPassword"
                      autoComplete="password-new"
                      autoCapitalize="none"
                      value={confirm}
                      onChangeText={setConfirm}
                      returnKeyType="go"
                      onSubmitEditing={submit}
                      editable={!busy}
                      accessibilityLabel={t('forgot.confirmPassword')}
                      testID="forgot-confirm"
                    />
                  </View>
                  {fieldError.confirm ? <Text style={styles.errorText}>{fieldError.confirm}</Text> : null}
                </View>

                <Button
                  title={busy ? t('forgot.saving') : t('forgot.save')}
                  onPress={submit}
                  size="large"
                  fullWidth
                  loading={busy}
                  icon="lock-reset"
                  testID="forgot-submit"
                />

                {resendIn > 0 ? (
                  <Text style={styles.resendWait}>{t('forgot.resendIn', { count: resendIn })}</Text>
                ) : (
                  <View style={styles.resendRow}>
                    <TouchableOpacity onPress={() => sendCode()} disabled={busy} style={styles.resendBtn} accessibilityRole="button" testID="forgot-resend">
                      <Text style={styles.resendText}>{t('forgot.resend')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => sendCode('sms')} disabled={busy} style={styles.resendBtn} accessibilityRole="button" testID="forgot-resend-sms">
                      <Text style={styles.resendText}>{t('forgot.resendSms')}</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </>
            )}

            {office ? null : (
              <TouchableOpacity
                onPress={() => { setOffice(true); setStep('phone'); setError(''); }}
                disabled={busy}
                style={styles.officeLink}
                accessibilityRole="button"
                testID="forgot-ask-office"
              >
                <Text style={styles.resendText}>{t('forgot.help')}</Text>
              </TouchableOpacity>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.gray900 },
  flex: { flex: 1 },
  scrollContent: { flexGrow: 1, justifyContent: 'center', padding: spacing.lg },
  logo: { marginBottom: spacing.lg },
  form: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: spacing.lg, ...shadow.raised },
  back: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: TOUCH_TARGET, alignSelf: 'flex-start' },
  backText: { fontSize: typography.size.md, color: colors.text, fontWeight: typography.weight.semibold },
  title: { fontSize: typography.size.xl, fontWeight: typography.weight.bold, color: colors.text, marginTop: spacing.sm },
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
  codeInput: { letterSpacing: 6, fontWeight: typography.weight.bold },
  eye: { padding: spacing.xs },
  errorText: { fontSize: typography.size.sm, color: colors.danger, marginTop: spacing.xs },
  resendWait: { fontSize: typography.size.sm, color: colors.textMuted, textAlign: 'center', marginTop: spacing.lg },
  resendRow: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: spacing.lg, marginTop: spacing.md },
  resendBtn: { minHeight: TOUCH_TARGET, justifyContent: 'center', paddingHorizontal: spacing.sm },
  resendText: { fontSize: typography.size.sm, color: colors.primary, fontWeight: typography.weight.semibold },
  officeLink: { minHeight: TOUCH_TARGET, justifyContent: 'center', alignItems: 'center', marginTop: spacing.md },
});

export default ForgotPasswordScreen;
