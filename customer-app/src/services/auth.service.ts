import apiClient, { handleApiError } from './api';
import { getStoredRefreshToken } from '@/lib/secureTokens';
import { forgetRegisteredPushToken, getRegisteredPushToken } from '@/lib/pushToken';
import { rememberPendingSignOut, signOutNotDone } from '@/lib/pendingSignOut';
import { silenceThisPhone } from '@/lib/pushRegistration';
import { ApiResponse, User } from '@app-types';

export interface SendOtpRequest {
  phone: string;
  channel?: 'sms' | 'whatsapp' | 'call';
}

export interface VerifyLoginRequest {
  phone: string;
  code: string;
}

export interface RegisterRequest {
  phone: string;
  code: string;
  full_name: string;
  email?: string;
  password?: string;
  verificationToken?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface SendOtpResponse {
  phone: string;
  /** Delivery channel the backend actually used ('whatsapp' | 'sms'). */
  channel?: 'whatsapp' | 'sms';
  userExists: boolean;
  userName: string | null;
  otpBypass?: boolean;
  /** 'bypass' | 'backend' | 'firebase' — which system verifies the code. */
  mode?: string;
  expiresInSec?: number;
  resendInSec?: number;
}

export interface AuthResponse {
  user: User;
  tokens: AuthTokens;
  /** Code sign-in only: whether the account has a PIN. */
  hasPin?: boolean;
}


/** Profile fields the server takes in its own (snake_case) names. */
interface ProfileUpdate {
  full_name?: string;
  email?: string;
  notification_enabled?: boolean;
  preferred_language?: string;
}

class AuthService {
  async sendOtp(data: SendOtpRequest): Promise<ApiResponse<SendOtpResponse>> {
    try {
      const response = await apiClient.post('/auth/send-otp', data);
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  /**
   * Is this code right? Asked on the code screen itself (sign-up, forgot PIN).
   * Returns the pass for the next step; undefined when the server does not know
   * this question yet — the code is then checked on the next step, as before.
   */
  async checkOtpCode(
    phone: string,
    code: string,
    purpose: 'register' | 'reset_pin'
  ): Promise<string | undefined> {
    try {
      const response = await apiClient.post('/auth/verify-otp', { phone, code, purpose });
      return response.data?.data?.verificationToken;
    } catch (error) {
      const failure = handleApiError(error);
      if (failure.statusCode === 404) return undefined;
      throw failure;
    }
  }

  async verifyLogin(data: VerifyLoginRequest): Promise<ApiResponse<AuthResponse>> {
    try {
      const response = await apiClient.post('/auth/verify-login', data);
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  async register(data: RegisterRequest): Promise<ApiResponse<AuthResponse>> {
    try {
      const response = await apiClient.post('/auth/verify-register', data);
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  async getProfile(): Promise<ApiResponse<User>> {
    try {
      const response = await apiClient.get('/auth/me');
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  async updateProfile(data: Partial<User> & ProfileUpdate): Promise<ApiResponse<User>> {
    try {
      const response = await apiClient.put('/auth/profile', data);
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  async logout(): Promise<ApiResponse<{ message: string }>> {
    // Send the refresh token so the server revokes THIS session (an empty
    // body revoked nothing — the token kept working after sign-out).
    const refreshToken = await getStoredRefreshToken();
    // …and this phone's push token, or the next person signing in here would
    // keep getting this customer's order messages.
    const pushToken = await getRegisteredPushToken();
    const details = { ...(refreshToken ? { refreshToken } : {}), ...(pushToken ? { pushToken } : {}) };
    try {
      const response = await apiClient.post('/auth/logout', refreshToken || pushToken ? details : undefined);
      await forgetRegisteredPushToken();
      return response.data;
    } catch (error) {
      const failure = handleApiError(error);
      if (signOutNotDone(failure.statusCode)) {
        // The customer is signed out here all the same: the phone goes quiet by
        // itself, and the server is told when it can be reached.
        await rememberPendingSignOut(details);
        void silenceThisPhone();
      }
      throw failure;
    }
  }

  /** Permanently delete the signed-in customer's account (store requirement). */
  async deleteAccount(pin?: string): Promise<ApiResponse<{ message: string }>> {
    try {
      // The server asks for the PIN again before it erases an account.
      const response = await apiClient.post('/auth/delete-account', pin ? { pin } : {});
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  // ─── 4-digit PIN flow ─────────────────────────────────────────────────
  // Mirrors the website's authApi PIN methods (commit fe406cc on web).
  // After the one-time OTP at registration the customer logs in with a PIN
  // forever — no more SMS per session. Used by:
  //   - RegisterScreen (set PIN after OTP success)
  //   - LoginScreen (PIN-or-OTP based on /pin-status)
  //   - SettingsScreen → "Change PIN"
  //   - Checkout re-auth (when inactive)
  // The screens themselves still need to be wired up; that's tracked in the
  // sync-audit doc and will land when the customer-app's OTP path is also
  // migrated to Firebase.

  async pinStatus(phone: string): Promise<ApiResponse<{ exists: boolean; hasPin: boolean; fullName?: string }>> {
    try {
      const response = await apiClient.get('/auth/pin-status', { params: { phone } });
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  async setPin(
    pin: string,
    currentPin?: string
  ): Promise<ApiResponse<{ ok: boolean; sessions_revoked?: boolean }>> {
    try {
      // Contract C2: { pin, current_pin? } — current_pin is REQUIRED by the
      // backend when the user already has a PIN set.
      const response = await apiClient.post('/auth/set-pin', {
        pin,
        ...(currentPin ? { current_pin: currentPin } : {}),
      });
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  async verifyPin(phone: string, pin: string): Promise<ApiResponse<AuthResponse>> {
    try {
      const response = await apiClient.post('/auth/verify-pin', { phone, pin });
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  async resetPin(idToken: string, newPin: string): Promise<ApiResponse<{ ok: boolean }>> {
    try {
      const response = await apiClient.post('/auth/reset-pin', { idToken, newPin });
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }

  async resetPinWithCode(
    phone: string,
    code: string,
    newPin: string,
    verificationToken?: string
  ): Promise<ApiResponse<{ ok: boolean }>> {
    try {
      const response = await apiClient.post('/auth/reset-pin', {
        phone,
        code,
        newPin,
        ...(verificationToken ? { verificationToken } : {}),
      });
      return response.data;
    } catch (error) {
      throw handleApiError(error);
    }
  }
}

export const authService = new AuthService();
export default authService;
