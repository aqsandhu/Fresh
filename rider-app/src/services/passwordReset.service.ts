// Forgotten password: a one-time code on WhatsApp / SMS, then a new password.
//
// These calls are made before anyone is signed in, so they use their own plain
// HTTP client: the main client answers a 401 by trying to renew the session and
// then announcing "your session has ended" — wrong on a sign-in screen, and an
// older server answers 401 for an address it does not know yet.
import axios from 'axios';
import { API_BASE_URL, API_TIMEOUT } from '../utils/constants';
import { ApiError } from './api';

const client = axios.create({
  baseURL: API_BASE_URL,
  timeout: API_TIMEOUT,
  headers: { 'Content-Type': 'application/json' },
});

export type CodeChannel = 'whatsapp' | 'sms';

function toApiError(error: unknown, fallback: string): ApiError {
  if (axios.isAxiosError(error)) {
    if (!error.response) return new ApiError('Check your internet connection', null, true);
    const data = error.response.data as { message?: string } | undefined;
    return new ApiError(data?.message || fallback, error.response.status);
  }
  return new ApiError(error instanceof Error ? error.message : fallback, null);
}

class PasswordResetService {
  /**
   * Whether the server can send a real code right now. False on any failure —
   * "Forgot password?" then asks the office instead (askOffice below), which
   * works without codes.
   */
  async isAvailable(): Promise<boolean> {
    try {
      const response = await client.get('/rider/auth-options');
      return response.data?.data?.passwordResetByCode === true;
    } catch {
      return false;
    }
  }

  /** Ask for a code. Resolves with the seconds to wait before asking again. */
  async requestCode(phone: string, channel?: CodeChannel): Promise<{ resendInSec: number }> {
    try {
      const response = await client.post('/rider/forgot-password/start', {
        phone,
        ...(channel ? { channel } : {}),
      });
      const wait = Number(response.data?.data?.resendInSec);
      return { resendInSec: Number.isFinite(wait) && wait > 0 ? wait : 45 };
    } catch (error) {
      throw toApiError(error, 'Could not send the code. Please try again.');
    }
  }

  /** No codes: tell the office. A person there sets a new password and calls. */
  async askOffice(phone: string): Promise<void> {
    try {
      await client.post('/rider/forgot-password/request', { phone });
    } catch (error) {
      throw toApiError(error, 'Could not reach the office. Please try again.');
    }
  }

  async resetPassword(phone: string, code: string, newPassword: string): Promise<void> {
    try {
      await client.post('/rider/forgot-password/reset', { phone, code, newPassword });
    } catch (error) {
      throw toApiError(error, 'Could not change the password. Please try again.');
    }
  }
}

export const passwordResetService = new PasswordResetService();
export default passwordResetService;
