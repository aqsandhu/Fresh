/**
 * Location plumbing. This module owns the expo-location / expo-task-manager
 * calls only — WHEN tracking runs is decided by store/dutyStore.ts.
 *
 * Two pipelines, deliberately separate:
 *   • Foreground watcher → callback (dutyStore sends it over the socket).
 *   • Background task    → REST `PUT /rider/location` (survives app kill).
 * Both ask the phone for positions even while standing still and send one only
 * when it is worth sending (`worthSending`): moved, or two minutes are over.
 */
import { Alert, Linking, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import authService from './auth.service';
import { t } from '../i18n';
import { haversineMeters } from '../utils/helpers';
import {
  LOCATION_TASK_NAME,
  MAX_ACCURACY_FOR_TRACKING,
  MAX_ACCURACY_FOR_PIN,
  GPS_LOCK_TIMEOUT_MS,
  TRACK_INTERVAL_MS,
  SEND_AFTER_DISTANCE_M,
  HEARTBEAT_MS,
  STORAGE_KEYS,
} from '../utils/constants';
import type { LocationFix, LocationNeed, LocationReadiness } from '../types';

export { MAX_ACCURACY_FOR_PIN, MAX_ACCURACY_FOR_TRACKING };

const toFix = (loc: Location.LocationObject): LocationFix => ({
  latitude: loc.coords.latitude,
  longitude: loc.coords.longitude,
  accuracy: loc.coords.accuracy ?? undefined,
  timestamp: loc.timestamp,
});

// ── What was sent last (shared by both pipelines) ───────────────────────────

interface TrackingHandlers {
  /** The office has a new position from this phone. */
  onSent: () => void;
  /** The phone reported a location error: look at its settings. */
  onProblem: () => void;
}
let handlers: TrackingHandlers = { onSent: () => undefined, onProblem: () => undefined };
/** Set by dutyStore, which this file cannot import (it imports this one). */
export const setTrackingHandlers = (next: TrackingHandlers): void => {
  handlers = next;
};

let lastAlive = 0;
let lastSent: { fix: LocationFix; at: number } | null = null;

export const markSent = (fix: LocationFix): void => {
  lastSent = { fix, at: Date.now() };
  handlers.onSent();
};
export const forgetSent = (): void => {
  lastSent = null;
  lastAlive = 0;
};
/** Good enough, and either he moved or the last one is two minutes old. */
export const worthSending = (fix: LocationFix): boolean => {
  if ((fix.accuracy ?? 9999) > MAX_ACCURACY_FOR_TRACKING) return false;
  // A few seconds early is fine: positions come every 10 s, not to the second.
  if (!lastSent || Date.now() - lastSent.at >= HEARTBEAT_MS - TRACK_INTERVAL_MS) return true;
  return haversineMeters(lastSent.fix, fix) >= SEND_AFTER_DISTANCE_M;
};

/**
 * No position worth sending for two minutes (indoors, weak GPS): tell the
 * office the phone is still there, so it does not end the duty as "silent".
 */
export const sayAliveIfDue = async (): Promise<void> => {
  const last = Math.max(lastAlive, lastSent?.at ?? 0);
  if (Date.now() - last < HEARTBEAT_MS - TRACK_INTERVAL_MS) return;
  const before = lastAlive;
  lastAlive = Date.now();
  try {
    await authService.stillAlive();
  } catch (err) {
    lastAlive = before; // asked again with the next position or timer
    console.warn('[Location] sign of life not sent:', err);
  }
};

// ── Background task (module scope: must be defined at import time) ──────────

TaskManager.defineTask(LOCATION_TASK_NAME, async ({ data, error }) => {
  if (error) {
    console.error('[Location] background task error:', error);
    handlers.onProblem();
    return;
  }
  const locations = (data as { locations?: Location.LocationObject[] } | undefined)?.locations;
  if (!locations?.length) return;
  const best = toFix(locations.reduce((a, b) => ((a.coords.accuracy ?? 9999) <= (b.coords.accuracy ?? 9999) ? a : b)));
  if (!worthSending(best)) {
    await sayAliveIfDue();
    return;
  }
  try {
    await authService.updateLocation(best.latitude, best.longitude, best.accuracy);
    markSent(best);
  } catch (err) {
    console.error('[Location] background update failed:', err);
  }
});

// ── What live tracking needs ────────────────────────────────────────────────

const LOCATION_NEEDS: readonly LocationNeed[] = ['gps', 'always', 'precise'];

export const hasForegroundPermission = async (): Promise<boolean> => {
  const { status } = await Location.getForegroundPermissionsAsync();
  return status === 'granted';
};

const hasBackgroundPermission = async (): Promise<boolean> => {
  try {
    const { status } = await Location.getBackgroundPermissionsAsync();
    return status === 'granted';
  } catch {
    return false;
  }
};

/**
 * The three things live tracking needs. Null = the phone gave no answer; that
 * is not "switched off", so callers keep what they knew.
 *
 * iOS: expo-location does not tell whether "Precise Location" is on, so there
 * it counts as on.
 */
export const readLocationReadiness = async (): Promise<LocationReadiness | null> => {
  try {
    const [gps, fg, always] = await Promise.all([
      Location.hasServicesEnabledAsync(),
      Location.getForegroundPermissionsAsync(),
      hasBackgroundPermission(),
    ]);
    const allowed = fg.status === 'granted';
    const has: Record<LocationNeed, boolean> = {
      gps,
      always: allowed && always,
      precise: allowed && (fg.android ? fg.android.accuracy === 'fine' : true),
    };
    const missing = LOCATION_NEEDS.filter((need) => !has[need]);
    return { ...has, allowed, missing, ready: missing.length === 0 };
  } catch (error) {
    console.warn('[Location] settings could not be read:', error);
    return null;
  }
};

// ── Asking for it ───────────────────────────────────────────────────────────

/**
 * Google Play "prominent disclosure": our own dialog BEFORE any system
 * location prompt, until the rider has agreed to it once. "Decline" = no prompt.
 */
export const showLocationDisclosure = async (): Promise<boolean> => {
  try {
    if ((await AsyncStorage.getItem(STORAGE_KEYS.LOCATION_DISCLOSURE)) === 'yes') return true;
  } catch {
    /* unreadable storage → show again */
  }
  return new Promise((resolve) => {
    Alert.alert(
      t('duty.disclosureTitle'),
      t('duty.disclosureBody'),
      [
        { text: t('duty.disclosureDecline'), style: 'cancel', onPress: () => resolve(false) },
        {
          text: t('duty.disclosureAccept'),
          onPress: async () => {
            try {
              await AsyncStorage.setItem(STORAGE_KEYS.LOCATION_DISCLOSURE, 'yes');
            } catch {
              /* non-fatal */
            }
            resolve(true);
          },
        },
      ],
      { cancelable: false }
    );
  });
};

/** Location while the app is open — all that pinning a door needs. */
export const requestForegroundLocation = async (): Promise<boolean> => {
  if (await hasForegroundPermission()) return true;
  if (!(await showLocationDisclosure())) return false;
  const { status } = await Location.requestForegroundPermissionsAsync();
  return status === 'granted';
};

const openPhoneLocationSwitch = async (): Promise<void> => {
  if (Platform.OS === 'android') await Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS');
  else await Linking.openSettings();
};

/**
 * One step towards one missing requirement, only ever after the rider pressed
 * its button. `again`: he was here before and it is still missing — Android
 * shows a refused prompt no second time, so open the settings page instead.
 */
export const takeLocationStep = async (need: LocationNeed, again: boolean): Promise<void> => {
  if (need === 'gps') {
    if (again || Platform.OS !== 'android') return openPhoneLocationSwitch();
    // The phone's own "Turn on location?" dialog; it throws when he says no.
    return Location.enableNetworkProviderAsync().catch(() => undefined);
  }
  if (!(await showLocationDisclosure())) return;
  if (again) return Linking.openSettings();
  const fg = await Location.getForegroundPermissionsAsync();
  if (fg.status !== 'granted' || need === 'precise') {
    // "While using" first, "all the time" as its own step (Android's rule).
    if (fg.canAskAgain === false) return Linking.openSettings();
    await Location.requestForegroundPermissionsAsync();
    return;
  }
  const bg = await Location.getBackgroundPermissionsAsync();
  if (bg.canAskAgain === false) return Linking.openSettings();
  // Android 11+: this opens the settings page with "Allow all the time".
  await Location.requestBackgroundPermissionsAsync();
};

// ── Background pipeline ─────────────────────────────────────────────────────

export const isBackgroundTrackingRunning = async (): Promise<boolean> => {
  try {
    return await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
  } catch {
    return false;
  }
};

export const startBackgroundTracking = async (): Promise<boolean> => {
  if (!(await hasBackgroundPermission())) return false;
  if (!TaskManager.isTaskDefined(LOCATION_TASK_NAME)) return false;
  const options: Location.LocationTaskOptions = {
    accuracy: Location.Accuracy.BestForNavigation,
    timeInterval: TRACK_INTERVAL_MS,
    distanceInterval: 0,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: 'Fresh Bazar Rider',
      notificationBody: t('duty.serviceNotice'),
      notificationColor: '#10B981',
      killServiceOnDestroy: false,
    },
  };
  try {
    // Also when it runs already: a service left over from an older app version
    // would keep its old settings (silent while the rider stands still).
    await Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, options);
    return true;
  } catch (error) {
    // Android starts it only while the app is on screen; one that runs goes on.
    if (await isBackgroundTrackingRunning()) return true;
    throw error;
  }
};

export const stopBackgroundTracking = async (): Promise<void> => {
  try {
    if (await isBackgroundTrackingRunning()) {
      await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
    }
  } catch (error) {
    console.error('[Location] stopBackgroundTracking:', error);
  }
};

// ── Foreground pipeline ─────────────────────────────────────────────────────

let foregroundSub: Location.LocationSubscription | null = null;

/** Every position the phone gives, good or poor, moving or not. */
export const startForegroundWatch = async (onFix: (fix: LocationFix) => void): Promise<boolean> => {
  if (!(await hasForegroundPermission())) return false;
  stopForegroundWatch();
  foregroundSub = await Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, timeInterval: TRACK_INTERVAL_MS, distanceInterval: 0 },
    (loc) => onFix(toFix(loc)),
    () => handlers.onProblem()
  );
  return true;
};

export const stopForegroundWatch = (): void => {
  foregroundSub?.remove();
  foregroundSub = null;
};

// ── One-shot fixes ──────────────────────────────────────────────────────────

export const getLastKnownLocation = async (): Promise<LocationFix | null> => {
  try {
    const loc = await Location.getLastKnownPositionAsync();
    return loc ? toFix(loc) : null;
  } catch {
    return null;
  }
};

export const getCurrentLocation = async (): Promise<LocationFix | null> => {
  try {
    if (!(await hasForegroundPermission())) return null;
    const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.BestForNavigation });
    return toFix(loc);
  } catch (error) {
    console.error('[Location] getCurrentLocation:', error);
    return null;
  }
};

/**
 * Watch GPS until a fix meets `maxAccuracy` or `timeout` elapses. Returns the
 * best fix if it meets the threshold, otherwise null.
 */
export const getAccurateLocation = (
  maxAccuracy: number = MAX_ACCURACY_FOR_PIN,
  timeout: number = GPS_LOCK_TIMEOUT_MS
): Promise<LocationFix | null> =>
  new Promise((resolve) => {
    void (async () => {
      try {
        if (!(await hasForegroundPermission())) {
          resolve(null);
          return;
        }
        let best: Location.LocationObject | null = null;
        let sub: Location.LocationSubscription | null = null;
        let settled = false;

        const finish = (value: Location.LocationObject | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          sub?.remove();
          resolve(value ? toFix(value) : null);
        };

        const timer = setTimeout(() => {
          finish(best && (best.coords.accuracy ?? 9999) <= maxAccuracy ? best : null);
        }, timeout);

        const created = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 },
          (loc) => {
            const acc = loc.coords.accuracy ?? 9999;
            if (acc < (best?.coords.accuracy ?? 9999)) best = loc;
            if (acc <= maxAccuracy) finish(loc);
          }
        );
        if (settled) created.remove();
        else sub = created;
      } catch (error) {
        console.error('[Location] getAccurateLocation:', error);
        resolve(null);
      }
    })();
  });
