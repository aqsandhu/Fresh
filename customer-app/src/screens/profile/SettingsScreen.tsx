import type { MaterialIconName } from '../../types/icons';
import { asCaughtError } from '@/lib/caughtError';
import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Switch,
  Alert,
  Modal,
  TextInput,
  AppState,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { MaterialIcons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { ProfileStackParamList } from '@app-types';
import { COLORS, SPACING, BORDER_RADIUS } from '@utils/constants';
import { useAuthStore } from '@store';
import { authService } from '@services/auth.service';
import { clearLastPhone } from '@/lib/phoneStorage';
import { getPushState, registerThisPhone, type PushState } from '@/lib/pushRegistration';

interface SettingItem {
  icon: string;
  title: string;
  subtitle?: string;
  type: 'toggle' | 'link' | 'button';
  value?: boolean;
  onPress?: () => void;
  onToggle?: (value: boolean) => void;
}

/** A row that shows only when messages cannot reach this phone, with what to do. */
function phoneNotificationRow(state: PushState, onPress: () => void): SettingItem[] {
  const subtitle = {
    blocked: 'This phone is blocking our notifications. Tap to turn them on in the phone settings.',
    offline: 'This phone could not be connected yet. Tap to try again.',
    'not-set-up': 'Phone notifications are not ready in this version of the app. Please update the app.',
  }[state as string];
  return subtitle
    ? [{ icon: 'notifications-off', title: 'Phone notifications are off', subtitle, type: 'link', onPress }]
    : [];
}

export const SettingsScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<ProfileStackParamList>>();
  const { user, isAuthenticated, logout } = useAuthStore();

  // Saved on the account (users.notification_enabled) — the same switch as
  // the website's "Order updates". Off = no push alerts (order status, rider,
  // delivery, cart reminders); the in-app inbox still keeps them.
  const [notifications, setNotifications] = useState(true);
  const [savingNotifications, setSavingNotifications] = useState(false);
  // Language for SMS / WhatsApp / push messages (users.preferred_language),
  // the same setting as the website's "Language for messages".
  const [language, setLanguage] = useState<'en' | 'ur'>('en');
  const [deleting, setDeleting] = useState(false);
  // The server asks for the PIN again before it erases an account.
  const [pinPromptOpen, setPinPromptOpen] = useState(false);
  const [deletePin, setDeletePin] = useState('');

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    authService
      .getProfile()
      .then((res: any) => {
        if (active && res?.data) {
          setNotifications(res.data.notification_enabled !== false);
          setLanguage(res.data.preferred_language === 'ur' ? 'ur' : 'en');
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  // The switch below is the account's; the PHONE can still refuse. Say so.
  const [pushState, setPushState] = useState<PushState>(getPushState());
  const checkPhone = useCallback(async (ask: boolean) => {
    if (!isAuthenticated) return;
    const state = await registerThisPhone({ ask });
    setPushState(state);
    // The phone's own question no longer appears after two refusals.
    if (ask && state === 'blocked') void Linking.openSettings();
  }, [isAuthenticated]);
  useEffect(() => {
    void checkPhone(false);
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void checkPhone(false);
    });
    return () => sub.remove();
  }, [checkPhone]);
  const turnOnPhoneNotifications = () => void checkPhone(true);

  const toggleNotifications = async (next: boolean) => {
    if (!isAuthenticated) {
      Toast.show({ type: 'info', text1: 'Please log in to change notifications' });
      return;
    }
    if (savingNotifications) return;
    const previous = notifications;
    setNotifications(next);
    setSavingNotifications(true);
    try {
      await authService.updateProfile({ notification_enabled: next });
      Toast.show({ type: 'success', text1: next ? 'Order notifications on' : 'Order notifications off' });
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setNotifications(previous);
      Toast.show({ type: 'error', text1: err?.message || 'Could not save — please try again' });
    } finally {
      setSavingNotifications(false);
    }
  };

  // Self-service account deletion — required by Play Store & App Store.
  // Two-step confirmation; anonymizes the account server-side and signs out.
  const handleDeleteAccount = () => {
    if (deleting) return;
    Alert.alert(
      'Delete Account',
      'Aap ka account hamesha ke liye delete ho jaye ga — naam, phone number, addresses sab hata diye jayen ge. Ye wapas nahi ho sakta. Jari rakhein?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            Alert.alert(
              'Aakhri tasdeeq',
              'Kya aap bilkul yaqeeni hain? Account foran delete ho jaye ga.',
              [
                { text: 'Nahi', style: 'cancel' },
                {
                  text: 'Haan, delete karein',
                  style: 'destructive',
                  onPress: () => {
                    setDeletePin('');
                    setPinPromptOpen(true);
                  },
                },
              ]
            );
          },
        },
      ]
    );
  };

  /** Last step: the PIN typed again (or none, for an account that never set one). */
  const confirmDeleteWithPin = async (pin?: string) => {
    if (deleting) return;
    setDeleting(true);
    try {
      await authService.deleteAccount(pin);
      setPinPromptOpen(false);
      Toast.show({ type: 'success', text1: 'Account deleted' });
      // The account is gone — so is its number on this phone (N1).
      await clearLastPhone().catch(() => {});
      await logout();
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setDeletePin('');
      Toast.show({
        type: 'error',
        text1: err?.message || 'Account delete nahi ho saka — dobara koshish karein',
      });
    } finally {
      setDeleting(false);
    }
  };

  const saveLanguage = async (next: 'en' | 'ur') => {
    if (next === language) return;
    const previous = language;
    setLanguage(next);
    try {
      await authService.updateProfile({ preferred_language: next });
      Toast.show({ type: 'success', text1: next === 'ur' ? 'پیغامات اب اردو میں' : 'Messages will be in English' });
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setLanguage(previous);
      Toast.show({ type: 'error', text1: err?.message || 'Could not save — please try again' });
    }
  };

  const chooseLanguage = () => {
    if (!isAuthenticated) {
      Toast.show({ type: 'info', text1: 'Please log in to change the message language' });
      return;
    }
    Alert.alert('Language for messages', 'SMS / WhatsApp / notification messages are sent in this language.', [
      { text: 'English', onPress: () => saveLanguage('en') },
      { text: 'اردو', onPress: () => saveLanguage('ur') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const settings: SettingItem[] = [
    {
      icon: 'notifications',
      title: 'Order Notifications',
      subtitle: 'Status changes, rider on the way and delivery alerts',
      type: 'toggle',
      value: notifications,
      onToggle: toggleNotifications,
    },
    ...(isAuthenticated && notifications ? phoneNotificationRow(pushState, turnOnPhoneNotifications) : []),
    {
      icon: 'verified-user',
      title: 'PIN Security',
      subtitle: 'Change your 4-digit login PIN',
      type: 'link',
      onPress: () => navigation.navigate('ChangePin'),
    },
    {
      icon: 'language',
      title: 'Language for messages',
      subtitle: language === 'ur' ? 'اردو' : 'English',
      type: 'link',
      onPress: chooseLanguage,
    },
    {
      icon: 'privacy-tip',
      title: 'Privacy Policy',
      type: 'link',
      onPress: () => navigation.navigate('StaticPage', { pageId: 'privacy' }),
    },
    {
      icon: 'description',
      title: 'Terms of Service',
      type: 'link',
      onPress: () => navigation.navigate('StaticPage', { pageId: 'terms' }),
    },
    {
      icon: 'help',
      title: 'FAQ',
      type: 'link',
      onPress: () => navigation.navigate('StaticPage', { pageId: 'faq' }),
    },
    {
      icon: 'local-shipping',
      title: 'Shipping Info',
      type: 'link',
      onPress: () => navigation.navigate('StaticPage', { pageId: 'shipping' }),
    },
    {
      icon: 'assignment-return',
      title: 'Returns Policy',
      type: 'link',
      onPress: () => navigation.navigate('StaticPage', { pageId: 'returns' }),
    },
  ];

  const renderSettingItem = (item: SettingItem, index: number) => (
    <TouchableOpacity
      key={index}
      style={[styles.settingItem, index === settings.length - 1 && styles.settingItemLast]}
      onPress={item.type === 'link' || item.type === 'button' ? item.onPress : undefined}
      disabled={item.type === 'toggle'}
      activeOpacity={item.type === 'toggle' ? 1 : 0.7}
    >
      <View style={styles.settingIcon}>
        <MaterialIcons name={item.icon as MaterialIconName} size={22} color={COLORS.primary600} />
      </View>
      <View style={styles.settingContent}>
        <Text style={styles.settingTitle}>{item.title}</Text>
        {item.subtitle && <Text style={styles.settingSubtitle}>{item.subtitle}</Text>}
      </View>
      {item.type === 'toggle' && (
        <Switch
          value={item.value}
          onValueChange={item.onToggle}
          trackColor={{ false: COLORS.gray300, true: COLORS.primary500 }}
          thumbColor={COLORS.white}
        />
      )}
      {item.type === 'link' && (
        <MaterialIcons name="chevron-right" size={22} color={COLORS.gray400} />
      )}
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()}>
          <MaterialIcons name="arrow-back" size={24} color={COLORS.gray700} />
        </TouchableOpacity>
        <Text style={styles.title}>Settings</Text>
        <View style={{ width: 24 }} />
      </View>

      <ScrollView showsVerticalScrollIndicator={false}>
        <View style={styles.userCard}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {(user?.fullName || 'U').charAt(0).toUpperCase()}
            </Text>
          </View>
          <View>
            <Text style={styles.userName}>{user?.fullName || 'User'}</Text>
            <Text style={styles.userPhone}>{user?.phone || ''}</Text>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Preferences</Text>
          <View style={styles.settingsCard}>
            {settings.map((item, index) => renderSettingItem(item, index))}
          </View>
        </View>

        {/* Danger zone — store-required self-service account deletion */}
        {isAuthenticated && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Account</Text>
            <View style={styles.settingsCard}>
              <TouchableOpacity
                style={[styles.settingItem, styles.settingItemLast]}
                onPress={handleDeleteAccount}
                activeOpacity={0.7}
                disabled={deleting}
              >
                <View style={[styles.settingIcon, styles.dangerIcon]}>
                  <MaterialIcons name="delete-forever" size={22} color={COLORS.error} />
                </View>
                <View style={styles.settingContent}>
                  <Text style={[styles.settingTitle, styles.dangerText]}>
                    {deleting ? 'Deleting…' : 'Delete Account'}
                  </Text>
                  <Text style={styles.settingSubtitle}>
                    Account aur zaati maloomat hamesha ke liye delete karein
                  </Text>
                </View>
                <MaterialIcons name="chevron-right" size={22} color={COLORS.gray400} />
              </TouchableOpacity>
            </View>
          </View>
        )}
        <View style={styles.bottomPadding} />
      </ScrollView>

      <Modal visible={pinPromptOpen} transparent animationType="fade" onRequestClose={() => setPinPromptOpen(false)}>
        <View style={styles.pinBackdrop}>
          <View style={styles.pinCard}>
            <Text style={styles.pinTitle}>Apna PIN likhein</Text>
            <Text style={styles.pinHelp}>Account delete karne ke liye apna 4 hindson ka PIN dobara likhein.</Text>
            <TextInput
              style={styles.pinInput}
              value={deletePin}
              onChangeText={(t) => setDeletePin(t.replace(/[^0-9]/g, '').slice(0, 4))}
              keyboardType="number-pad"
              secureTextEntry
              maxLength={4}
              autoFocus
              accessibilityLabel="4-digit PIN"
              testID="delete-pin-input"
            />
            <TouchableOpacity
              style={[styles.pinDelete, (deletePin.length !== 4 || deleting) && styles.pinDisabled]}
              disabled={deletePin.length !== 4 || deleting}
              onPress={() => confirmDeleteWithPin(deletePin)}
              accessibilityRole="button"
              testID="delete-pin-confirm"
            >
              <Text style={styles.pinDeleteText}>{deleting ? 'Deleting…' : 'Account delete karein'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => confirmDeleteWithPin(undefined)} disabled={deleting} accessibilityRole="button" testID="delete-no-pin">
              <Text style={styles.pinLink}>Main ne kabhi PIN nahi banaya</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setPinPromptOpen(false)} disabled={deleting} accessibilityRole="button">
              <Text style={styles.pinCancel}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.gray50 },
  pinBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: SPACING.lg },
  pinCard: { backgroundColor: COLORS.white, borderRadius: BORDER_RADIUS.lg, padding: SPACING.lg },
  pinTitle: { fontSize: 18, fontWeight: '700', color: COLORS.gray900 },
  pinHelp: { fontSize: 14, color: COLORS.gray600, marginTop: SPACING.xs },
  pinInput: {
    marginTop: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.gray300,
    borderRadius: BORDER_RADIUS.md,
    paddingVertical: SPACING.sm,
    fontSize: 24,
    letterSpacing: 12,
    textAlign: 'center',
    color: COLORS.gray900,
  },
  pinDelete: { marginTop: SPACING.md, backgroundColor: COLORS.error, borderRadius: BORDER_RADIUS.md, paddingVertical: SPACING.md, alignItems: 'center' },
  pinDisabled: { opacity: 0.5 },
  pinDeleteText: { color: COLORS.white, fontWeight: '700', fontSize: 15 },
  pinLink: { marginTop: SPACING.md, textAlign: 'center', color: COLORS.gray600, textDecorationLine: 'underline', fontSize: 13 },
  pinCancel: { marginTop: SPACING.md, textAlign: 'center', color: COLORS.gray700, fontWeight: '600' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    backgroundColor: COLORS.white,
  },
  title: { fontSize: 18, fontWeight: '600', color: COLORS.gray900 },
  userCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    margin: SPACING.lg,
    padding: SPACING.lg,
    backgroundColor: COLORS.white,
    borderRadius: BORDER_RADIUS.xl,
  },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: COLORS.primary100,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarText: { fontSize: 22, fontWeight: '700', color: COLORS.primary600 },
  userName: { fontSize: 17, fontWeight: '600', color: COLORS.gray900 },
  userPhone: { fontSize: 14, color: COLORS.gray500, marginTop: 2 },
  section: { paddingHorizontal: SPACING.lg },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.gray500,
    marginBottom: SPACING.sm,
    textTransform: 'uppercase',
  },
  settingsCard: {
    backgroundColor: COLORS.white,
    borderRadius: BORDER_RADIUS.lg,
    overflow: 'hidden',
  },
  settingItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.gray100,
  },
  settingItemLast: { borderBottomWidth: 0 },
  settingIcon: {
    width: 40,
    height: 40,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.primary50,
    justifyContent: 'center',
    alignItems: 'center',
  },
  settingContent: { flex: 1, marginLeft: SPACING.md },
  settingTitle: { fontSize: 15, fontWeight: '500', color: COLORS.gray900 },
  settingSubtitle: { fontSize: 12, color: COLORS.gray500, marginTop: 2 },
  dangerIcon: { backgroundColor: '#FEE2E2' },
  dangerText: { color: COLORS.error },
  bottomPadding: { height: SPACING.xxl },
});

export default SettingsScreen;
