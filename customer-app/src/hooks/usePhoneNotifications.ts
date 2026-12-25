import { useEffect } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useAuthStore } from '@store';
import { notificationService } from '@services/notification.service';
import { getPushState, registerThisPhone, resetPushState } from '@/lib/pushRegistration';
import { finishPendingSignOut } from '@/lib/pendingSignOut';

/**
 * Phone notifications follow who is signed in.
 *
 * Signed in: this phone registers after EVERY sign-in and on app start. Every
 * one, because a new PIN takes all phones off the account's list, and another
 * number can sign in without a sign-out in between (checkout). If it did not
 * work (no internet, permission given later in the phone settings) it is tried
 * again whenever the app comes back to the front.
 *
 * Signed out: a sign-out the server did not hear about is finished as soon as
 * it can be reached.
 */
export function usePhoneNotifications(): void {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);
  // Renewed by every sign-in (PIN, code, sign-up, new PIN).
  const signedInAt = useAuthStore((s) => s.pinVerifiedAt);

  useEffect(() => {
    if (!isAuthenticated) {
      resetPushState();
      // NetInfo reports the present state at once, then every change.
      const stopNetWatch = NetInfo.addEventListener((net) => {
        if (net.isConnected && net.isInternetReachable !== false) void finishPendingSignOut();
      });
      const appState = AppState.addEventListener('change', (next) => {
        if (next === 'active') void finishPendingSignOut();
      });
      return () => {
        stopNetWatch();
        appState.remove();
      };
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
  }, [isAuthenticated, userId, signedInAt]);
}
