// Signed out while the server could not be reached: the session and this phone's
// push address are still on the server, which would keep sending the customer's
// order messages here. What is needed to finish is kept (in the phone's secure
// storage) and sent as soon as the server answers.
import * as SecureStore from 'expo-secure-store';
import axios from 'axios';
import { API_BASE_URL, API_TIMEOUT } from '@utils/constants';

const KEY = 'freshbazar_pending_sign_out';

export interface SignOutDetails {
  refreshToken?: string;
  pushToken?: string;
}

/** No answer, or "busy / down": the sign-out did not happen on the server. */
export const signOutNotDone = (status: number | undefined): boolean =>
  !status || status >= 500 || status === 429;

export async function rememberPendingSignOut(details: SignOutDetails): Promise<void> {
  if (!details.refreshToken && !details.pushToken) return;
  await SecureStore.setItemAsync(KEY, JSON.stringify(details)).catch(() => undefined);
}

let running: Promise<boolean> | null = null;

/** Finish an unfinished sign-out. True when nothing is left to do. Never throws. */
export function finishPendingSignOut(): Promise<boolean> {
  if (!running) {
    running = finish().finally(() => {
      running = null;
    });
  }
  return running;
}

async function finish(): Promise<boolean> {
  try {
    const saved = await SecureStore.getItemAsync(KEY);
    if (!saved) return true;
    try {
      // Not through apiClient: that would send the session of whoever is signed
      // in now, and the server would take the push address off that person.
      await axios.post(`${API_BASE_URL}/auth/logout`, JSON.parse(saved), { timeout: API_TIMEOUT });
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (signOutNotDone(status)) return false;
    }
    await SecureStore.deleteItemAsync(KEY);
    return true;
  } catch {
    return false;
  }
}
