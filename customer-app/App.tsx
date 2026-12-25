import React, { useEffect } from 'react';
import { AppState, LogBox, View, Text, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { AppNavigator } from '@navigation';
import { useNetworkStatus } from '@hooks';
import { useAuthStore, useWishlistStore } from '@store';
import { notificationService } from '@services/notification.service';
import { whenNavigationReady } from '@navigation/navigationUtils';
import { openNotification } from '@/lib/openNotification';
import { getPushState, registerThisPhone, resetPushState } from '@/lib/pushRegistration';
import { COLORS, SPACING } from '@utils/constants';
import { ErrorBoundary, MarketingCartTracker } from '@components/common';
import { VariableWeightNoticeModal } from '@components/common/VariableWeightNoticeModal';
import { refreshWidgetConfig } from '@/lib/appWidget';

// Create React Query client
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 2,
      staleTime: 5 * 60 * 1000, // 5 minutes
      refetchOnWindowFocus: false,
    },
  },
});

// Ignore specific warnings
LogBox.ignoreLogs([
  'Non-serializable values were found in the navigation state',
  'ViewPropTypes will be removed from React Native',
  'expo-notifications',
  'expo-notifications:',
]);

// Network Status Banner Component
const NetworkStatusBanner: React.FC = () => {
  const { isConnected, isInternetReachable } = useNetworkStatus(true);
  
  if (isConnected && isInternetReachable !== false) {
    return null;
  }

  return (
    <View style={bannerStyles.container}>
      <Text style={bannerStyles.text}>
        {!isConnected ? 'No Internet Connection' : 'Limited Connectivity'}
      </Text>
    </View>
  );
};

const bannerStyles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.error,
    paddingVertical: SPACING.xs,
    paddingHorizontal: SPACING.md,
    alignItems: 'center',
  },
  text: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: '500',
  },
});

export default function App() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  useEffect(() => {
    // Initialize app
    console.log('Fresh Bazar Customer App Started');
    // Pull the latest admin-managed widget content and redraw any
    // home-screen widgets (no-op on iOS / builds without the module).
    refreshWidgetConfig().catch(() => {});
  }, []);

  // A tap on a phone notification opens the page it is about.
  useEffect(
    () =>
      notificationService.addNotificationResponseListener((data) => {
        whenNavigationReady(() => openNotification(data));
      }),
    []
  );

  // The wishlist follows the account (W22): after sign-in, and on app start
  // with a session, join this phone's unsent changes or read the account's list.
  useEffect(() => {
    if (!isAuthenticated) return;
    useWishlistStore.getState().syncWithAccount().catch(() => {
      /* offline: keep this phone's list; it is joined next time */
    });
  }, [isAuthenticated]);

  // Phone notifications: this phone registers after sign-in and on app start.
  // If it did not work (no internet, permission given later in the phone
  // settings) it is tried again whenever the app comes back to the front.
  useEffect(() => {
    if (!isAuthenticated) {
      resetPushState();
      return;
    }
    void registerThisPhone({ ask: true });
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active' && getPushState() !== 'on') void registerThisPhone({ ask: false });
    });
    const stopTokenWatch = notificationService.addPushTokenListener(() => {
      void registerThisPhone({ ask: false });
    });
    return () => {
      appState.remove();
      stopTokenWatch();
    };
  }, [isAuthenticated]);

  return (
    <GestureHandlerRootView style={styles.container}>
      <SafeAreaProvider>
        <ErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <NetworkStatusBanner />
            <AppNavigator />
            <VariableWeightNoticeModal />
            {/* AiChatWidget is mounted once inside TabNavigator */}
            <MarketingCartTracker />
          </QueryClientProvider>
        </ErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
