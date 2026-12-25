import { notificationService } from '@services/notification.service';
import { setRegisteredPushToken } from '@/lib/pushToken';

/**
 * Can this phone show our messages?
 *  on          — the server has this phone's address
 *  blocked     — the customer (or the phone) does not allow notifications
 *  not-set-up  — this app build has no Firebase file (docs/PUSH_NOTIFICATIONS.md)
 *  offline     — not reached; tried again when the app is opened next
 *  unsupported — Expo Go / emulator
 */
export type PushState = 'on' | 'blocked' | 'not-set-up' | 'offline' | 'unsupported' | 'unknown';

let state: PushState = 'unknown';
let running: Promise<PushState> | null = null;

export const getPushState = (): PushState => state;

/** Forget the result (sign-out): the next customer's sign-in registers again. */
export function resetPushState(): void {
  state = 'unknown';
}

/**
 * Tell the server which phone to notify. `ask` shows the phone's permission
 * question if it was not answered yet. Never throws.
 */
export function registerThisPhone({ ask }: { ask: boolean }): Promise<PushState> {
  if (!running) {
    running = register(ask).finally(() => {
      running = null;
    });
  }
  return running;
}

async function register(ask: boolean): Promise<PushState> {
  try {
    const result = await notificationService.getPushToken({ ask });
    if (result.token === null) {
      state = result.reason;
      return state;
    }
    const saved = await notificationService.sendPushTokenToServer(result.token);
    if (saved.success) await setRegisteredPushToken(result.token);
    state = saved.success ? 'on' : 'offline';
  } catch (error) {
    // The words Android's Firebase library uses when google-services.json was
    // not in the build. Anything else (no internet, Expo down) is tried again.
    const message = String((error as Error)?.message ?? error);
    state = /firebase|FirebaseApp|google-services|SENDER_ID|INVALID_SENDER/i.test(message) ? 'not-set-up' : 'offline';
    console.warn(`Phone notifications are off (${state}): ${message}`);
  }
  return state;
}
