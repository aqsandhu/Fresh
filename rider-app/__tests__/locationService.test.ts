// GPS plumbing: our own disclosure BEFORE the system prompt (Google Play
// policy), fixes that are too inaccurate are never sent, the background task
// sends only its best fix, and "pin this house" waits for an accurate lock.
const mockLoc = {
  hasServicesEnabledAsync: jest.fn(),
  enableNetworkProviderAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
  getBackgroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  requestBackgroundPermissionsAsync: jest.fn(),
  hasStartedLocationUpdatesAsync: jest.fn(),
  startLocationUpdatesAsync: jest.fn(async (..._args: unknown[]) => undefined),
  stopLocationUpdatesAsync: jest.fn(async () => undefined),
  watchPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  Accuracy: { High: 4, BestForNavigation: 6 },
};
// A Proxy: the module is read lazily (mockLoc does not exist yet when the factory runs).
jest.mock('expo-location', () => new Proxy({}, { get: (_t, key) => (key === '__esModule' ? true : (mockLoc as Record<string | symbol, unknown>)[key]) }));
// defineTask runs while the module loads — read its handler from the mock's calls.
jest.mock('expo-task-manager', () => ({ __esModule: true, defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
const mockAuth = { updateLocation: jest.fn(async () => undefined), stillAlive: jest.fn(async () => undefined) };
jest.mock('../src/services/auth.service', () => ({ __esModule: true, get default() { return mockAuth; } }));

import { Alert, Linking, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as loc from '../src/services/location.service';
import { HEARTBEAT_MS, MAX_ACCURACY_FOR_TRACKING } from '../src/utils/constants';

const taskManager = jest.requireMock('expo-task-manager') as { defineTask: jest.Mock; isTaskDefined: jest.Mock };
const backgroundTask = taskManager.defineTask.mock.calls[0][1] as (a: { data?: unknown; error?: unknown }) => Promise<void>;

const position = (accuracy: number, lat = 32.5) => ({ coords: { latitude: lat, longitude: 74.1, accuracy }, timestamp: 1 });
const granted = { status: 'granted' };

beforeEach(async () => {
  jest.clearAllMocks();
  loc.forgetSent();
  mockLoc.getForegroundPermissionsAsync.mockResolvedValue(granted);
  mockLoc.getBackgroundPermissionsAsync.mockResolvedValue(granted);
  await AsyncStorage.clear();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('what live tracking needs', () => {
  const read = (gps: boolean, fg: object, bg: string) => {
    mockLoc.hasServicesEnabledAsync.mockResolvedValue(gps);
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue(fg);
    mockLoc.getBackgroundPermissionsAsync.mockResolvedValue({ status: bg });
    return loc.readLocationReadiness();
  };
  it.each([
    ['all on', true, { status: 'granted', android: { accuracy: 'fine' } }, 'granted', []],
    ['location switched off', false, { status: 'granted', android: { accuracy: 'fine' } }, 'granted', ['gps']],
    ['only while using the app', true, { status: 'granted', android: { accuracy: 'fine' } }, 'denied', ['always']],
    ['approximate only', true, { status: 'granted', android: { accuracy: 'coarse' } }, 'granted', ['precise']],
    ['nothing allowed', false, { status: 'denied', android: { accuracy: 'none' } }, 'denied', ['gps', 'always', 'precise']],
    ['iPhone (it does not tell about precise)', true, { status: 'granted', ios: { scope: 'always' } }, 'granted', []],
  ])('%s', async (_n, gps, fg, bg, missing) => {
    expect(await read(gps, fg, bg)).toMatchObject({ missing, ready: missing.length === 0, allowed: fg.status === 'granted' });
  });
  it('the phone gives no answer: unknown, not "off"', async () => {
    mockLoc.hasServicesEnabledAsync.mockRejectedValue(new Error('x'));
    expect(await loc.readLocationReadiness()).toBeNull();
  });
});

describe('one step per press', () => {
  const agree = () => jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => { void buttons?.[1].onPress?.(); });
  let settings: jest.SpyInstance;
  let page: jest.SpyInstance;
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
    settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    page = jest.spyOn(Linking, 'sendIntent').mockResolvedValue(undefined);
    mockLoc.requestForegroundPermissionsAsync.mockResolvedValue(granted);
    mockLoc.requestBackgroundPermissionsAsync.mockResolvedValue(granted);
    mockLoc.enableNetworkProviderAsync.mockResolvedValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('our notice comes first, in the words Google asks for; "Decline" means no system prompt at all', async () => {
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue({ status: 'undetermined' });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.[0].onPress?.());
    await loc.takeLocationStep('always', false);
    expect(alert.mock.calls[0][1]).toMatch(/^Fresh Bazar Rider collects location data to enable live order tracking and assignment of nearby orders even when the app is closed or not in use\./);
    expect(mockLoc.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(settings).not.toHaveBeenCalled();
    expect(await loc.requestForegroundLocation()).toBe(false);
  });

  it('nothing allowed yet: only the first prompt; "all the time" is a step of its own', async () => {
    const alert = agree();
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue({ status: 'undetermined' });
    await loc.takeLocationStep('always', false);
    expect(mockLoc.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(mockLoc.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue(granted);
    mockLoc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'denied' });
    await loc.takeLocationStep('always', false);
    expect(mockLoc.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(1); // agreed once
  });

  it('approximate only: the phone asks for precise', async () => {
    agree();
    await loc.takeLocationStep('precise', false);
    expect(mockLoc.requestForegroundPermissionsAsync).toHaveBeenCalled();
  });

  it('asked before, or the phone will not ask again: the settings page', async () => {
    agree();
    await loc.takeLocationStep('precise', true);
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: false });
    await loc.takeLocationStep('always', false);
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue(granted);
    mockLoc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: false });
    await loc.takeLocationStep('always', false);
    expect(settings).toHaveBeenCalledTimes(3);
    expect(mockLoc.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(mockLoc.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('location switched off: the phone asks to turn it on; a "no" is respected, the next press opens the page', async () => {
    mockLoc.enableNetworkProviderAsync.mockRejectedValueOnce(new Error('refused'));
    await loc.takeLocationStep('gps', false);
    expect(page).not.toHaveBeenCalled();
    await loc.takeLocationStep('gps', true);
    expect(page).toHaveBeenCalledWith('android.settings.LOCATION_SOURCE_SETTINGS');
  });

  it('pinning a door asks for "while using the app" only', async () => {
    agree();
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue({ status: 'undetermined' });
    expect(await loc.requestForegroundLocation()).toBe(true);
    expect(mockLoc.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('background', () => {
  it('starts only with permission and a defined task; keeps the one that runs', async () => {
    mockLoc.hasStartedLocationUpdatesAsync.mockResolvedValue(false);
    expect(await loc.startBackgroundTracking()).toBe(true);
    expect(mockLoc.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect(mockLoc.startLocationUpdatesAsync.mock.calls[0]).toEqual([expect.any(String), expect.objectContaining({ distanceInterval: 0 })]);
    // Android refuses a new start while the app is not on screen; a running one goes on.
    mockLoc.startLocationUpdatesAsync.mockRejectedValueOnce(new Error('not in foreground'));
    mockLoc.hasStartedLocationUpdatesAsync.mockResolvedValue(true);
    expect(await loc.startBackgroundTracking()).toBe(true);
    taskManager.isTaskDefined.mockReturnValueOnce(false);
    expect(await loc.startBackgroundTracking()).toBe(false);
    mockLoc.getBackgroundPermissionsAsync.mockResolvedValue({ status: 'denied' });
    expect(await loc.startBackgroundTracking()).toBe(false);
  });

  it('stops only when running', async () => {
    mockLoc.hasStartedLocationUpdatesAsync.mockResolvedValue(true);
    await loc.stopBackgroundTracking();
    expect(mockLoc.stopLocationUpdatesAsync).toHaveBeenCalled();
    mockLoc.hasStartedLocationUpdatesAsync.mockRejectedValue(new Error('x'));
    expect(await loc.isBackgroundTrackingRunning()).toBe(false);
  });

  it('standing still it sends only a sign of life every two minutes', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await backgroundTask({ data: { locations: [position(10)] } });
    await backgroundTask({ data: { locations: [position(10)] } });
    expect(mockAuth.updateLocation).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1_000_000 + HEARTBEAT_MS);
    await backgroundTask({ data: { locations: [position(10)] } });
    expect(mockAuth.updateLocation).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('the background task sends its MOST accurate fix, and nothing when all are too rough', async () => {
    await backgroundTask({ data: { locations: [position(80, 1), position(15, 2), position(40, 3)] } });
    expect(mockAuth.updateLocation).toHaveBeenCalledWith(2, 74.1, 15);
    mockAuth.updateLocation.mockClear();
    await backgroundTask({ data: { locations: [position(MAX_ACCURACY_FOR_TRACKING + 1)] } });
    await backgroundTask({ data: { locations: [] } });
    await backgroundTask({ error: new Error('gps off') });
    expect(mockAuth.updateLocation).not.toHaveBeenCalled();
    mockAuth.updateLocation.mockRejectedValueOnce(new Error('offline'));
    await expect(backgroundTask({ data: { locations: [position(10)] } })).resolves.toBeUndefined();
  });
});

describe('indoors, no position good enough', () => {
  const rough = { data: { locations: [position(MAX_ACCURACY_FOR_TRACKING + 1)] } };
  it('says "still here" at most every two minutes, without a position; tried again after a failure', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const now = jest.spyOn(Date, 'now').mockReturnValue(10_000_000);
    mockAuth.stillAlive.mockRejectedValueOnce(new Error('offline'));
    await backgroundTask(rough);
    await backgroundTask(rough);
    await backgroundTask(rough);
    expect(mockAuth.stillAlive).toHaveBeenCalledTimes(2); // the failed one, then one that worked
    now.mockReturnValue(10_000_000 + HEARTBEAT_MS);
    await backgroundTask(rough);
    expect(mockAuth.stillAlive).toHaveBeenCalledTimes(3);
    expect(mockAuth.updateLocation).not.toHaveBeenCalled();
    now.mockRestore();
  });
});

describe('foreground', () => {
  it('passes on every fix; a too rough one is not worth sending', async () => {
    let cb: ((l: ReturnType<typeof position>) => void) | undefined;
    const remove = jest.fn();
    mockLoc.watchPositionAsync.mockImplementation(async (_o: unknown, f: typeof cb) => { cb = f; return { remove }; });
    const onFix = jest.fn();
    expect(await loc.startForegroundWatch(onFix)).toBe(true);
    cb!(position(10));
    cb!(position(MAX_ACCURACY_FOR_TRACKING + 50));
    expect(onFix.mock.calls.map(([fix]) => loc.worthSending(fix))).toEqual([true, false]);
    loc.stopForegroundWatch();
    expect(remove).toHaveBeenCalled();
  });

  it('no permission, no watcher', async () => {
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue({ status: 'denied' });
    expect(await loc.startForegroundWatch(jest.fn())).toBe(false);
    expect(await loc.getCurrentLocation()).toBeNull();
    expect(await loc.getAccurateLocation()).toBeNull();
  });

  it('one-shot fixes', async () => {
    mockLoc.getLastKnownPositionAsync.mockResolvedValueOnce(position(30)).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('x'));
    expect(await loc.getLastKnownLocation()).toMatchObject({ latitude: 32.5, accuracy: 30 });
    expect(await loc.getLastKnownLocation()).toBeNull();
    expect(await loc.getLastKnownLocation()).toBeNull();
    mockLoc.getCurrentPositionAsync.mockResolvedValueOnce(position(5)).mockRejectedValueOnce(new Error('x'));
    expect(await loc.getCurrentLocation()).toMatchObject({ accuracy: 5 });
    expect(await loc.getCurrentLocation()).toBeNull();
  });
});

describe('pinning a house: wait for an accurate lock', () => {
  it('returns as soon as a fix is accurate enough', async () => {
    const remove = jest.fn();
    mockLoc.watchPositionAsync.mockImplementation(async (_o: unknown, f: (l: unknown) => void) => {
      setTimeout(() => { f(position(60)); f(position(8)); }, 0);
      return { remove };
    });
    expect(await loc.getAccurateLocation(10, 5000)).toMatchObject({ accuracy: 8 });
    expect(remove).toHaveBeenCalled();
  });

  it('gives up (null) when nothing is accurate enough in time', async () => {
    mockLoc.watchPositionAsync.mockImplementation(async (_o: unknown, f: (l: unknown) => void) => {
      f(position(60));
      return { remove: jest.fn() };
    });
    expect(await loc.getAccurateLocation(10, 30)).toBeNull();
  });
});
