import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { User, AuthState } from '@app-types';
import { authService } from '@services/auth.service';
import { STORAGE_KEYS } from '@utils/constants';
import { noteServerOtpMode } from '@utils/otpBypass';
import {
  storeTokens,
  setStoredToken,
  clearTokens,
} from '@/lib/secureTokens';
import { registerSessionHandlers } from '@/lib/sessionEvents';
import { socketService } from '@services/socket.service';
import { toAppUser } from '@/lib/userShape';
import { asCaughtError } from '@/lib/caughtError';
import { PinSavedError } from '@/lib/pinSavedError';

/** The copy of the signed-in customer that is read back when the app starts. */
async function rememberUser(user: User): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user));
}

interface AuthStore extends AuthState {
  // Actions
  sendOtp: (
    phone: string,
    channel?: 'whatsapp' | 'sms'
  ) => Promise<{
    userExists: boolean;
    userName: string | null;
    /** Channel the backend actually delivered on (undefined in bypass/firebase modes). */
    channel?: 'whatsapp' | 'sms';
  }>;
  /** hasPin: false = the account has no PIN yet (offer to choose one); undefined = not said. */
  verifyOTP: (phone: string, otp: string) => Promise<{ hasPin?: boolean }>;
  register: (
    phone: string,
    code: string,
    fullName: string,
    email?: string,
    password?: string,
    /** The pass from the code screen (authService.checkOtpCode). */
    verificationToken?: string
  ) => Promise<void>;
  logout: () => Promise<void>;
  updateUser: (user: Partial<User>) => void;
  /** Read the profile from the server (name changed on the website, …). Quiet on failure. */
  refreshUser: () => Promise<void>;
  setUser: (user: User | null) => void;
  setToken: (token: string | null) => void;
  setLoading: (isLoading: boolean) => void;
  // 4-digit PIN flow
  verifyWithPin: (phone: string, pin: string) => Promise<void>;
  setPin: (pin: string) => Promise<void>;
  /** Throws PinSavedError when the PIN was saved but the sign-in after it failed. */
  resetPinAndLogin: (phone: string, code: string, newPin: string, verificationToken?: string) => Promise<void>;
  /** Bumps pinVerifiedAt so the checkout re-auth gate stops asking. */
  markPinVerified: () => void;
  /** Last successful PIN verification (epoch ms). */
  pinVerifiedAt: number | null;
}

export const useAuthStore = create<AuthStore>()(
  persist(
    (set, get) => ({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      pinVerifiedAt: null,

      sendOtp: async (phone: string, channel?: 'whatsapp' | 'sms') => {
        set({ isLoading: true });
        try {
          const response = await authService.sendOtp({ phone, channel });
          if (response.success && response.data) {
            // The server says whether codes are real (WhatsApp / SMS) or the
            // temporary fixed one — the sign-in screens follow it.
            noteServerOtpMode(response.data);
            return {
              userExists: response.data.userExists,
              userName: response.data.userName,
              channel: response.data.channel,
            };
          }
          throw new Error('Failed to send OTP');
        } finally {
          set({ isLoading: false });
        }
      },

      verifyOTP: async (phone: string, otp: string) => {
        set({ isLoading: true });
        try {
          const response = await authService.verifyLogin({ phone, code: otp });
          const { hasPin } = response.data ?? {};
          if (response.success && response.data) {
            const { tokens } = response.data;
            const user = toAppUser(response.data.user);
            await storeTokens(tokens.accessToken, tokens.refreshToken);
            await rememberUser(user);
            set({
              user,
              token: tokens.accessToken,
              isAuthenticated: true,
              pinVerifiedAt: Date.now(),
            });
          }
          return { hasPin };
        } finally {
          set({ isLoading: false });
        }
      },

      register: async (
        phone: string,
        code: string,
        fullName: string,
        email?: string,
        password?: string,
        verificationToken?: string
      ) => {
        set({ isLoading: true });
        try {
          const response = await authService.register({
            phone,
            code,
            full_name: fullName,
            email,
            password: password || undefined,
            ...(verificationToken ? { verificationToken } : {}),
          });
          if (response.success && response.data) {
            const { tokens } = response.data;
            const user = toAppUser(response.data.user);
            await storeTokens(tokens.accessToken, tokens.refreshToken);
            await rememberUser(user);
            set({
              user,
              token: tokens.accessToken,
              isAuthenticated: true,
              // The code was just checked: checkout must not ask for a PIN now.
              pinVerifiedAt: Date.now(),
            });
          }
        } finally {
          set({ isLoading: false });
        }
      },

      logout: async () => {
        set({ isLoading: true });
        try {
          await authService.logout();
        } catch (error) {
          console.error('Logout error:', error);
        } finally {
          // Tear down the socket before tokens disappear so the next session
          // never inherits this user's authenticated connection.
          socketService.disconnect();
          await clearTokens();
          await AsyncStorage.removeItem(STORAGE_KEYS.USER);
          // The cart, wishlist and checkout choices belong to the person who
          // just signed out. Left in place they became the NEXT account's
          // cart on a shared phone (and were pushed to that account's server
          // cart on its first change).
          clearPersonalStores();
          set({
            user: null,
            token: null,
            isAuthenticated: false,
            isLoading: false,
            pinVerifiedAt: null,
          });
        }
      },

      updateUser: (userData: Partial<User>) => {
        const currentUser = get().user;
        if (!currentUser) return;
        // Whichever spelling of the name was changed, both follow.
        const changedName = userData.fullName ?? userData.full_name;
        const user = toAppUser({
          ...currentUser,
          ...userData,
          ...(changedName !== undefined ? { fullName: changedName, full_name: changedName } : {}),
        });
        set({ user });
        // The start-up copy too: it kept the state from the last sign-in, so a
        // new name was gone again after closing the app.
        rememberUser(user).catch(() => undefined);
      },

      refreshUser: async () => {
        if (!get().isAuthenticated) return;
        try {
          const response = await authService.getProfile();
          if (response.success && response.data?.id && response.data.id === get().user?.id) {
            get().updateUser(response.data);
          }
        } catch {
          /* offline: the saved copy stays */
        }
      },

      setUser: (user: User | null) => {
        set({ user: user ? toAppUser(user) : null, isAuthenticated: !!user });
      },

      setToken: (token: string | null) => {
        set({ token });
        if (token) {
          setStoredToken(token);
        } else {
          clearTokens();
        }
      },

      setLoading: (isLoading: boolean) => {
        set({ isLoading });
      },

      // ── 4-digit PIN flow ──────────────────────────────────────────────
      verifyWithPin: async (phone: string, pin: string) => {
        set({ isLoading: true });
        try {
          const response = await authService.verifyPin(phone, pin);
          if (response.success && response.data) {
            const { tokens } = response.data;
            const user = toAppUser(response.data.user);
            await storeTokens(tokens.accessToken, tokens.refreshToken);
            await rememberUser(user);
            set({
              user,
              token: tokens.accessToken,
              isAuthenticated: true,
              pinVerifiedAt: Date.now(),
            });
          }
        } finally {
          set({ isLoading: false });
        }
      },

      setPin: async (pin: string) => {
        set({ isLoading: true });
        try {
          await authService.setPin(pin);
          set({ pinVerifiedAt: Date.now() });
        } finally {
          set({ isLoading: false });
        }
      },

      resetPinAndLogin: async (phone: string, code: string, newPin: string, verificationToken?: string) => {
        set({ isLoading: true });
        try {
          await authService.resetPinWithCode(phone, code, newPin, verificationToken);
          // Sign in with the new PIN: the code may have run out by now.
          const response = await authService.verifyPin(phone, newPin).catch((error: unknown) => {
            throw new PinSavedError(asCaughtError(error).message || 'The sign-in did not finish.');
          });
          if (response.success && response.data) {
            const { tokens } = response.data;
            const user = toAppUser(response.data.user);
            await storeTokens(tokens.accessToken, tokens.refreshToken);
            await rememberUser(user);
            set({
              user,
              token: tokens.accessToken,
              isAuthenticated: true,
              pinVerifiedAt: Date.now(),
            });
          }
        } finally {
          set({ isLoading: false });
        }
      },

      markPinVerified: () => {
        set({ pinVerifiedAt: Date.now() });
      },
    }),
    {
      name: 'auth-storage',
      storage: createJSONStorage(() => AsyncStorage),
      // Token is kept in SecureStore, not in the AsyncStorage-persisted blob.
      partialize: (state) => ({
        user: state.user,
        isAuthenticated: state.isAuthenticated,
        pinVerifiedAt: state.pinVerifiedAt,
      }),
    }
  )
);

/**
 * Wipe what is personal on this device after an explicit sign-out. Required
 * lazily: the cart store pulls in the API layer, which reports back to this
 * file, so a top-level import would be circular.
 */
function clearPersonalStores(): void {
  try {
    const { useCartStore } = require('./cartStore');
    const { useWishlistStore } = require('./wishlistStore');
    const { useCheckoutStore } = require('./checkoutStore');
    const { useNotificationStore } = require('./notificationStore');
    useCartStore.setState({ items: [], cartsByCity: {}, unsaved: null, savedCityId: null });
    useWishlistStore.getState().clear?.();
    useCheckoutStore.getState().resetCheckout?.();
    useNotificationStore.getState().clearNotifications?.();
  } catch (error) {
    console.error('Could not clear personal data on sign-out:', error);
  }
}

registerSessionHandlers({
  onClear: () => {
    // A session that EXPIRED keeps the cart (the same person signs back in),
    // but its socket must go: it was authenticated as the old user and would
    // keep receiving that user's order events under the next sign-in.
    socketService.disconnect();
    useAuthStore.setState({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
    });
  },
  onTokenUpdate: (token) => {
    useAuthStore.setState({ token, isAuthenticated: true });
    // Keep the live socket authenticated with the refreshed token
    socketService.updateAuthToken(token);
  },
});

export default useAuthStore;
