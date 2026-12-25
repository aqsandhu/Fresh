// ============================================================================
// Runtime configuration (API URL, GPS thresholds, storage keys). Design tokens
// live in src/theme; copy lives in src/i18n.
// ============================================================================
import Constants from 'expo-constants';

const isDevelopment = __DEV__;

const getDevHost = (): string | null => {
  const hostUri =
    (Constants.expoConfig as any)?.hostUri ||
    (Constants as any).expoGoConfig?.debuggerHost ||
    (Constants.manifest2 as any)?.extra?.expoGo?.debuggerHost ||
    (Constants as any).manifest?.debuggerHost ||
    null;
  if (!hostUri) return null;
  const host = String(hostUri).split(':')[0];
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : null;
};

const getApiBaseUrl = (): string => {
  const envUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (envUrl) {
    return envUrl.replace(/\/$/, '');
  }

  if (!isDevelopment) {
    return 'https://api.freshbazar.pk/api';
  }
  // Metro's hostUri contains the dev-machine address the device/emulator is
  // already using to reach the bundler (LAN IP for Wi-Fi devices, 10.0.2.2
  // for Android emulators) — both can also reach the backend on 3000.
  const devHost = getDevHost();
  if (devHost) {
    return `http://${devHost}:3000/api`;
  }
  // Fallback for tunnel mode: set EXPO_PUBLIC_API_URL instead of editing this.
  return 'http://192.168.119.226:3000/api';
};

export const API_BASE_URL = getApiBaseUrl();
export const API_TIMEOUT = 30000;
/** A photo on a weak 2G signal needs minutes, not seconds; it uploads in the background. */
export const PHOTO_UPLOAD_TIMEOUT = 180000;

/** App version shown in Login/Settings — from app.json via expo-constants. */
export const APP_VERSION: string =
  (Constants.expoConfig as any)?.version || (Constants as any).manifest?.version || '1.0.0';

// ── GPS thresholds (meters) ─────────────────────────────────────────────────
/** Ignore tracking fixes worse than this. The accuracy goes along with each one. */
export const MAX_ACCURACY_FOR_TRACKING = 100;
/** Reject address pins worse than this (a pin is reused for every future order). */
export const MAX_ACCURACY_FOR_PIN = 8;
/** Max time to wait for a pin-quality GPS fix. */
export const GPS_LOCK_TIMEOUT_MS = 60_000;
/** How often the phone hands over a position (also while standing still). */
export const TRACK_INTERVAL_MS = 10_000;
/** A position is sent when the rider moved this far… */
export const SEND_AFTER_DISTANCE_M = 10;
/** …or when this long has passed, so a waiting rider never looks lost. */
export const HEARTBEAT_MS = 2 * 60_000;
/** While on duty: is location still switched on and fully allowed? */
export const LOCATION_CHECK_MS = 15_000;

// ── Storage keys ───────────────────────────────────────────────────────────
export const STORAGE_KEYS = {
  SETTINGS: 'settings-storage',
  AUTH: 'auth-storage',
  DUTY: 'duty-storage',
  /** Old one-list queue; read once and moved to UNSENT_ENTRY keys. */
  OFFLINE_QUEUE: '@offline_queue',
  /** Prefix: one key per entry saved on the phone until the server has it. */
  UNSENT_ENTRY: '@rider_unsent:',
  /** v2: the wording changed, so it is shown once more. */
  LOCATION_DISCLOSURE: 'fb_rider_location_disclosure_v2',
} as const;

// ── Android notification channels ──────────────────────────────────────────
export const NOTIFICATION_CHANNELS = {
  NEW_TASK: 'new-task',
  TASK_UPDATE: 'task-update',
  CHAT: 'chat',
} as const;

// ── Map defaults (Gujrat) ──────────────────────────────────────────────────
export const MAP_CONFIG = {
  defaultLatitude: 32.5742,
  defaultLongitude: 74.0789,
  delta: 0.0025,
} as const;

/** Background location task identifier (expo-task-manager). */
export const LOCATION_TASK_NAME = 'background-location-task';

/** Public website (for "apply to become a rider" and policy links). */
export const WEBSITE_URL = (process.env.EXPO_PUBLIC_WEBSITE_URL?.trim() || 'https://www.freshbazar.pk').replace(/\/$/, '');
export const RIDER_APPLY_URL = `${WEBSITE_URL}/work-as-rider`;
/** Store rule (Google Play user-data policy): the policy must be reachable from inside the app. */
export const PRIVACY_POLICY_URL = `${WEBSITE_URL}/privacy`;
export const TERMS_URL = `${WEBSITE_URL}/terms`;
/** Where a rider asks for his account and data to be erased (accounts are opened by the office). */
export const PRIVACY_EMAIL = 'privacy@freshbazar.pk';
