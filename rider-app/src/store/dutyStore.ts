/**
 * Duty store — the ONLY owner of "on duty" state and the GPS lifecycle.
 *
 *   goOnDuty()      : location ready? → PUT /rider/status available →
 *                     foreground watcher (socket) + background task (REST)
 *   goOffDuty()     : PUT /rider/status offline → stop both pipelines
 *   checkLocation() : reads the phone's location settings. If something live
 *                     tracking needs is gone while on duty, duty ends by
 *                     itself and the office is told why. It never starts duty:
 *                     that stays the rider's own press.
 *   resume()        : on app start, re-arm tracking if he was on duty — unless
 *                     the office took him off duty meanwhile.
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import authService from '../services/auth.service';
import socketService from '../services/socket.service';
import { notificationService } from '../services/notification.service';
import {
  readLocationReadiness,
  setTrackingHandlers,
  startForegroundWatch,
  stopForegroundWatch,
  startBackgroundTracking,
  stopBackgroundTracking,
  getLastKnownLocation,
  sayAliveIfDue,
  worthSending,
  markSent,
  forgetSent,
} from '../services/location.service';
import { offlineQueue } from '../utils/offlineQueue';
import { useAuthStore } from './authStore';
import { HEARTBEAT_MS, LOCATION_CHECK_MS, STORAGE_KEYS } from '../utils/constants';
import { getApiErrorMessage, isNetworkError } from '../services/api';
import { t } from '../i18n';
import type { LocationFix, LocationNeed, LocationReadiness, OffDutyReason } from '../types';

export type DutyOutcome = 'ok' | 'location_needed' | 'error';

interface DutyState {
  /** Persisted: rider intends to be on duty. */
  isOnDuty: boolean;
  isSwitching: boolean;
  /** Foreground pipelines actually running. */
  isTracking: boolean;
  backgroundTracking: boolean;
  /** The phone's location settings as last read; null = not read yet. */
  location: LocationReadiness | null;
  /** Persisted: duty ended by itself because location went off — until he is on duty again. */
  stoppedByLocation: boolean;
  /** Latest fix (any accuracy) for UI + distance estimates. */
  lastFix: LocationFix | null;
  /** When the office last got a position from this phone. */
  lastSentAt: number | null;
  error: string | null;

  goOnDuty: () => Promise<DutyOutcome>;
  goOffDuty: (opts?: { silent?: boolean }) => Promise<void>;
  resume: () => Promise<void>;
  checkLocation: () => Promise<LocationReadiness | null>;
  /** The office may have taken him off duty while this phone was not listening. */
  followServer: () => Promise<void>;
  /** The office took him off duty. */
  endedByOffice: () => Promise<void>;
  clearError: () => void;
  /** Called by authStore on logout — stops tracking without a server call. */
  teardown: () => Promise<void>;
}

/** Work that needs live location (new pickups, the way to a new task) is locked. */
export const isLocationLocked = (state: Pick<DutyState, 'location'>): boolean => state.location?.ready === false;

const REASONS: Record<LocationNeed, OffDutyReason> = {
  gps: 'location_off',
  always: 'location_not_always',
  precise: 'location_not_precise',
};

const OLDEST_HEARTBEAT_MS = 10 * 60_000;

let timer: ReturnType<typeof setInterval> | null = null;
/** Grows with every duty change: an answer asked for before it is out of date. */
let changes = 0;
/** An "off duty because of location" on its way to the server. */
let offReport: Promise<void> | null = null;

export const useDutyStore = create<DutyState>()(
  persist(
    (set, get) => {
      const send = async (fix: LocationFix) => {
        const riderId = useAuthStore.getState().rider?.id;
        if (!riderId || !get().isOnDuty) return;
        if (!socketService.emitLocation(riderId, fix.latitude, fix.longitude, fix.accuracy)) {
          await authService.updateLocation(fix.latitude, fix.longitude, fix.accuracy);
        }
        markSent(fix);
      };
      const sendQuietly = (fix: LocationFix) =>
        void send(fix).catch((error) => console.warn('[Duty] position not sent:', getApiErrorMessage(error)));

      const onFix = (fix: LocationFix) => {
        set({ lastFix: fix });
        if (worthSending(fix)) sendQuietly(fix);
      };

      /** Settings check, and a sign of life when the phone gives no new position. */
      const onTimer = async () => {
        const location = await get().checkLocation();
        const { isOnDuty, lastFix, lastSentAt } = get();
        if (!isOnDuty || (location && !location.ready)) return;
        if (Date.now() - (lastSentAt ?? 0) < HEARTBEAT_MS) return;
        // Older than that, "he is here" would no longer be true.
        const fresh = lastFix && Date.now() - (lastFix.timestamp ?? 0) <= OLDEST_HEARTBEAT_MS;
        if (lastFix && fresh && worthSending(lastFix)) sendQuietly(lastFix);
        else await sayAliveIfDue();
      };

      const startTracking = async () => {
        socketService.connect();
        const fg = await startForegroundWatch(onFix);
        const bg = await startBackgroundTracking().catch((err) => {
          console.warn('[Duty] background tracking unavailable:', err);
          return false;
        });
        const seed = await getLastKnownLocation();
        if (!get().isOnDuty) {
          // Went off duty while this was starting.
          await stopTracking();
          return;
        }
        if (timer) clearInterval(timer);
        timer = setInterval(() => void onTimer(), LOCATION_CHECK_MS);
        set({ isTracking: fg, backgroundTracking: bg });
        if (seed && !get().lastSentAt) onFix(seed);
      };

      const stopTracking = async () => {
        if (timer) clearInterval(timer);
        timer = null;
        stopForegroundWatch();
        forgetSent();
        set({ isTracking: false, backgroundTracking: false, lastSentAt: null });
        await stopBackgroundTracking();
      };

      const endDuty = async (patch: Partial<DutyState> = {}) => {
        changes += 1;
        set({ isOnDuty: false, isSwitching: false, ...patch });
        await stopTracking();
      };

      /** Tell the server now, or as soon as there is signal. */
      const reportOffDuty = async (reason: OffDutyReason) => {
        try {
          await authService.updateDutyStatus(false, reason);
        } catch {
          await offlineQueue.addAction('update_status', { status: 'offline', reason });
        }
      };

      return {
        isOnDuty: false,
        isSwitching: false,
        isTracking: false,
        backgroundTracking: false,
        location: null,
        stoppedByLocation: false,
        lastFix: null,
        lastSentAt: null,
        error: null,

        clearError: () => set({ error: null }),

        checkLocation: async () => {
          const location = await readLocationReadiness();
          if (!location) return get().location;
          set({ location });
          if (!location.ready && get().isOnDuty) {
            await endDuty({ stoppedByLocation: true });
            notificationService.notifyInfo(t('location.stoppedTitle'), t('location.stoppedBody')).catch(() => {});
            // Not waited for: on a weak signal it takes long, and he is off duty here already.
            offReport = reportOffDuty(REASONS[location.missing[0]]);
          }
          return location;
        },

        goOnDuty: async () => {
          if (get().isSwitching || get().isOnDuty) return 'error';
          set({ isSwitching: true, error: null });
          try {
            const location = await get().checkLocation();
            if (location && !location.ready) {
              set({ isSwitching: false });
              return 'location_needed';
            }
            // An older "off duty", on its way or waiting on the phone, must not undo this.
            await offReport;
            await offlineQueue.dropDutyChanges();
            // Tell the backend first so dispatch can assign; if this fails we
            // never start tracking (nothing to track for).
            await authService.updateDutyStatus(true);
            changes += 1;
            set({ isOnDuty: true, isSwitching: false, stoppedByLocation: false });
          } catch (error) {
            set({ isSwitching: false, error: getApiErrorMessage(error) });
            return 'error';
          }
          await startTracking().catch((error) => console.error('[Duty] tracking did not start:', error));
          return 'ok';
        },

        goOffDuty: async ({ silent } = {}) => {
          if (get().isSwitching && !silent) return;
          set({ isSwitching: true, error: null });
          try {
            await offlineQueue.dropDutyChanges();
            await authService.updateDutyStatus(false);
          } catch (error) {
            // Offline: queue the status flip so the server learns about it.
            if (isNetworkError(error)) await offlineQueue.addAction('update_status', { status: 'offline' });
            else if (!silent) {
              // Still on duty for the office, so tracking goes on.
              set({ isSwitching: false, error: getApiErrorMessage(error) });
              return;
            }
          }
          await endDuty({ stoppedByLocation: false });
        },

        endedByOffice: async () => {
          if (!get().isOnDuty) return;
          await endDuty({ stoppedByLocation: false });
          notificationService.notifyInfo(t('duty.off'), t('duty.adminOff')).catch(() => {});
        },

        followServer: async () => {
          const at = changes;
          if (!get().isOnDuty || get().isSwitching) return;
          const { status } = await authService.getProfile();
          if (at !== changes || get().isSwitching) return;
          if (status === 'offline' || status === 'on_leave') await get().endedByOffice();
        },

        resume: async () => {
          await dutyLoaded();
          // Asked for first: location gone while the app was closed ends the duty here.
          await get().checkLocation();
          if (!get().isOnDuty) {
            // Make sure no orphaned background task keeps running.
            await stopBackgroundTracking();
            return;
          }
          await startTracking();
          await get().followServer().catch(() => undefined); // no signal: the socket asks again on connect
        },

        teardown: () => endDuty({ error: null, stoppedByLocation: false }),
      };
    },
    {
      name: STORAGE_KEYS.DUTY,
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ isOnDuty: state.isOnDuty, stoppedByLocation: state.stoppedByLocation }),
    }
  )
);

/** The saved duty state has been read from the phone's storage. */
export const dutyLoaded = (): Promise<void> =>
  useDutyStore.persist.hasHydrated()
    ? Promise.resolve()
    : new Promise((resolve) => {
        const stop = useDutyStore.persist.onFinishHydration(() => {
          stop();
          resolve();
        });
      });

setTrackingHandlers({
  onSent: () => useDutyStore.setState({ lastSentAt: Date.now() }),
  onProblem: () => void dutyLoaded().then(() => useDutyStore.getState().checkLocation()),
});

export default useDutyStore;
