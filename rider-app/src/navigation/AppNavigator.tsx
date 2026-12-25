import React, { useEffect, useRef, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { AppState, AppStateStatus, Platform, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { useAuthStore } from '../store/authStore';
import { useTaskStore } from '../store/taskStore';
import { useDutyStore, isLocationLocked } from '../store/dutyStore';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useOfflineSync } from '../hooks/useOfflineSync';
import { notificationService, NotificationTapData } from '../services/notification.service';
import { socketService } from '../services/socket.service';
import { useT } from '../i18n';
import { colors, typography } from '../theme';
import {
  navigationRef,
  getPendingRedirect,
  clearPendingRedirect,
  navigateToTask,
  navigateToChat,
  navigateToTab,
  navigateToLocationSetup,
} from './navigationUtils';
import type { RootStackParamList, AuthStackParamList, MainTabParamList } from '../types';

import LoginScreen from '../screens/auth/LoginScreen';
import ForgotPasswordScreen from '../screens/auth/ForgotPasswordScreen';
import HomeScreen from '../screens/home/HomeScreen';
import TasksListScreen from '../screens/tasks/TasksListScreen';
import TaskDetailScreen from '../screens/tasks/TaskDetailScreen';
import ChatScreen from '../screens/tasks/ChatScreen';
import EarningsScreen from '../screens/profile/EarningsScreen';
import ProfileScreen from '../screens/profile/ProfileScreen';
import SettingsScreen from '../screens/settings/SettingsScreen';
import HelpScreen from '../screens/settings/HelpScreen';
import LocationSetupScreen from '../screens/location/LocationSetupScreen';
import ReviewsScreen from '../screens/profile/ReviewsScreen';

const Stack = createNativeStackNavigator<RootStackParamList>();
const AuthStack = createNativeStackNavigator<AuthStackParamList>();
const Tab = createBottomTabNavigator<MainTabParamList>();

const navTheme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, background: colors.background, primary: colors.primary, card: colors.surface, text: colors.text, border: colors.border },
};

type TabIcon = keyof typeof MaterialCommunityIcons.glyphMap;
const tabIcons: Record<keyof MainTabParamList, { active: TabIcon; inactive: TabIcon }> = {
  Home: { active: 'home-variant', inactive: 'home-variant-outline' },
  Tasks: { active: 'clipboard-list', inactive: 'clipboard-list-outline' },
  Earnings: { active: 'wallet', inactive: 'wallet-outline' },
  Profile: { active: 'account-circle', inactive: 'account-circle-outline' },
};

/** Icon + label + padding; the phone's own button or gesture bar comes on top of it. */
const TAB_BAR_HEIGHT = 66;

const MainTabs = () => {
  const { t } = useT();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const activeCount = useTaskStore((s) => s.activeTasks.length);
  return (
    <Tab.Navigator
      id="MainTabs"
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.tabInactive,
        tabBarStyle: {
          backgroundColor: colors.tabBar,
          borderTopWidth: 0,
          height: TAB_BAR_HEIGHT + insets.bottom,
          paddingTop: 6,
          paddingBottom: insets.bottom + 4,
        },
        // Four labels share the width, so here (only) big fonts are capped.
        tabBarLabel: ({ color, children }) => (
          <Text style={[styles.tabLabel, { color }]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            {children}
          </Text>
        ),
        tabBarIcon: ({ focused, color }) => (
          <MaterialCommunityIcons name={focused ? tabIcons[route.name].active : tabIcons[route.name].inactive} size={26} color={color} />
        ),
      })}
    >
      <Tab.Screen name="Home" component={HomeScreen} options={{ title: t('tabs.home') }} />
      <Tab.Screen
        name="Tasks"
        component={TasksListScreen}
        options={{
          title: t('tabs.tasks'),
          tabBarBadge: activeCount > 0 ? activeCount : undefined,
          // The circle has a fixed size: big fonts must not push the number out of it.
          tabBarBadgeStyle: {
            backgroundColor: colors.primary,
            color: colors.white,
            fontWeight: typography.weight.bold,
            fontSize: 13 / Math.max(1, fontScale),
            lineHeight: 18 / Math.max(1, fontScale),
          },
        }}
      />
      <Tab.Screen name="Earnings" component={EarningsScreen} options={{ title: t('tabs.earnings') }} />
      <Tab.Screen name="Profile" component={ProfileScreen} options={{ title: t('tabs.profile') }} />
    </Tab.Navigator>
  );
};

const AuthNavigator = () => (
  <AuthStack.Navigator id="AuthStack" screenOptions={{ headerShown: false }}>
    <AuthStack.Screen name="Login" component={LoginScreen} />
    <AuthStack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
  </AuthStack.Navigator>
);

/** Everything that must run while a rider is signed in. */
const SessionEffects: React.FC<{ justSignedIn: boolean }> = ({ justSignedIn }) => {
  const { isOffline } = useOnlineStatus();
  useOfflineSync(isOffline);

  // Resume duty tracking, open the socket, register push, wire notification taps.
  useEffect(() => {
    socketService.connect();
    let setup: ReturnType<typeof setTimeout> | undefined;
    useDutyStore
      .getState()
      .resume()
      .then(() => {
        // Straight after signing in: say what is missing to start work. He can
        // leave with "Not now"; from then on the card on Home says it.
        if (justSignedIn && isLocationLocked(useDutyStore.getState())) setup = setTimeout(navigateToLocationSetup, 400);
      })
      .catch(() => {});
    useTaskStore.getState().refreshAll().catch(() => {});
    useAuthStore.getState().refreshProfile().catch(() => {});

    let detach: (() => void) | null = null;
    const onTap = (data: NotificationTapData) => {
      if (data.type === 'chat' && data.orderId) {
        navigateToChat(data.orderId, data.orderNumber);
        return;
      }
      if (data.taskId) {
        navigateToTask(data.taskId);
        return;
      }
      navigateToTab('Tasks');
    };
    notificationService.bootstrap(onTap).then((unsub) => {
      detach = unsub;
    });
    return () => {
      clearTimeout(setup);
      detach?.();
    };
  }, [justSignedIn]);

  // Re-sync when the app returns to the foreground.
  useEffect(() => {
    const checkLocation = () => void useDutyStore.getState().checkLocation().catch(() => {});
    const onChange = (state: AppStateStatus) => {
      if (state === 'active') {
        socketService.connect();
        useTaskStore.getState().fetchActiveTasks().catch(() => {});
        checkLocation();
        // The office may have taken him off duty while the app was asleep.
        useDutyStore.getState().followServer().catch(() => {});
        notificationService.clearBadge().catch(() => {});
      }
    };
    const subs = [AppState.addEventListener('change', onChange)];
    // Android: back from the pulled-down quick settings, where location is switched off.
    if (Platform.OS === 'android') subs.push(AppState.addEventListener('focus', checkLocation));
    return () => subs.forEach((sub) => sub.remove());
  }, []);

  return null;
};

const MainNavigator: React.FC<{ justSignedIn: boolean }> = ({ justSignedIn }) => {
  const { t } = useT();
  return (
    <>
      <SessionEffects justSignedIn={justSignedIn} />
      <Stack.Navigator id="RootStack" screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
        <Stack.Screen name="MainTabs" component={MainTabs} />
        <Stack.Screen name="TaskDetail" component={TaskDetailScreen} />
        <Stack.Screen name="Chat" component={ChatScreen} options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t('settings.title') }} />
        <Stack.Screen name="Help" component={HelpScreen} options={{ title: t('help.title') }} />
        <Stack.Screen name="LocationSetup" component={LocationSetupScreen} options={{ title: t('location.header') }} />
        <Stack.Screen name="Reviews" component={ReviewsScreen} options={{ title: t('reviews.title') }} />
      </Stack.Navigator>
    </>
  );
};

/** Screens with a dark top. */
const DARK_TOP = ['Home', 'Login', 'ForgotPassword'];

const AppNavigator = () => {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const prevAuth = useRef(isAuthenticated);
  const [route, setRoute] = useState<string>();
  const onRoute = () => setRoute(navigationRef.getCurrentRoute()?.name);

  // After re-login, return to the tab the rider was on when the session ended.
  useEffect(() => {
    if (isAuthenticated && !prevAuth.current) {
      const pending = getPendingRedirect();
      if (pending) {
        clearPendingRedirect();
        setTimeout(() => navigateToTab(pending), 150);
      }
    }
    prevAuth.current = isAuthenticated;
  }, [isAuthenticated]);

  return (
    <NavigationContainer ref={navigationRef} theme={navTheme} onReady={onRoute} onStateChange={onRoute}>
      {/* White clock and battery on the dark screens, dark ones on the white headers. */}
      <StatusBar style={!route || DARK_TOP.includes(route) ? 'light' : 'dark'} />
      {isAuthenticated ? <MainNavigator justSignedIn={!prevAuth.current} /> : <AuthNavigator />}
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  tabLabel: { fontSize: typography.size.xs, fontWeight: typography.weight.semibold, textAlign: 'center' },
});

export default AppNavigator;
