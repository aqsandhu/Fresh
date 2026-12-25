// Duty owns the GPS, and the phone's location settings own the duty: it starts
// only with location on + "all the time" + precise, ends by itself the moment
// one of them is gone (the office is told why), and never starts by itself.
// Only expo-location, the server and the socket are fakes here.
const mockServer = { updateDutyStatus: jest.fn(), updateLocation: jest.fn(), stillAlive: jest.fn(async () => undefined), getProfile: jest.fn() };
jest.mock('../src/services/auth.service', () => ({ __esModule: true, get default() { return mockServer; } }));
const mockSocket = { connect: jest.fn(), emitLocation: jest.fn(), disconnect: jest.fn() };
jest.mock('../src/services/socket.service', () => ({ __esModule: true, get default() { return mockSocket; }, get socketService() { return mockSocket; } }));
const mockNotify = { notifyInfo: jest.fn(async () => undefined) };
jest.mock('../src/services/notification.service', () => ({ get notificationService() { return mockNotify; } }));
const mockSignedIn = { rider: { id: 'r1' }, isAuthenticated: true };
jest.mock('../src/store/authStore', () => ({ useAuthStore: { getState: () => mockSignedIn } }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { ApiError } from '../src/services/api';
import { useDutyStore, isLocationLocked } from '../src/store/dutyStore';
import { processQueuedAction } from '../src/store/taskStore';
import { offlineQueue } from '../src/utils/offlineQueue';
import { HEARTBEAT_MS, LOCATION_CHECK_MS, STORAGE_KEYS } from '../src/utils/constants';
import type { LocationNeed } from '../src/types';

const Loc = Location as unknown as Record<string, jest.Mock>;
const backgroundTask = (TaskManager.defineTask as jest.Mock).mock.calls[0][1] as (a: { data?: unknown; error?: unknown }) => Promise<void>;
const duty = () => useDutyStore.getState();
const noSignal = () => new ApiError('Check your internet connection', null, true);
const position = (accuracy = 12, latitude = 32.57) => ({ coords: { latitude, longitude: 74.07, accuracy }, timestamp: Date.now() });
/** The phone gives a position / an error to the watcher. */
let phoneGives: (p: ReturnType<typeof position>) => void = () => undefined;
let phoneFails: () => void = () => undefined;

/** The phone's settings. */
const phone = (missing: LocationNeed[] = [], allowed = true) => {
  Loc.hasServicesEnabledAsync.mockResolvedValue(!missing.includes('gps'));
  Loc.getForegroundPermissionsAsync.mockResolvedValue(
    allowed ? { status: 'granted', android: { accuracy: missing.includes('precise') ? 'coarse' : 'fine' } } : { status: 'denied', android: { accuracy: 'none' } }
  );
  Loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: missing.includes('always') ? 'denied' : 'granted' });
};
/** Let everything that is on its way arrive (works with fake timers). */
const settle = async () => {
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
};
const pass = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(ms);
  await settle();
};
const ON = [[true]];

beforeEach(async () => {
  jest.useFakeTimers();
  await duty().teardown();
  jest.clearAllMocks();
  await offlineQueue.dropDutyChanges();
  phone();
  Loc.watchPositionAsync.mockImplementation(async (_o: unknown, onPosition: typeof phoneGives, onError: typeof phoneFails) => {
    phoneGives = onPosition;
    phoneFails = onError;
    return { remove: jest.fn() };
  });
  Loc.getLastKnownPositionAsync.mockResolvedValue(null);
  Loc.hasStartedLocationUpdatesAsync.mockResolvedValue(true);
  Loc.startLocationUpdatesAsync.mockResolvedValue(undefined);
  mockServer.updateDutyStatus.mockResolvedValue(undefined);
  mockServer.updateLocation.mockResolvedValue(undefined);
  mockServer.getProfile.mockResolvedValue({ status: 'available' });
  mockSocket.emitLocation.mockReturnValue(true);
  offlineQueue.configure({ owner: () => 'r1', send: processQueuedAction });
  useDutyStore.setState({ location: null, lastFix: null, error: null });
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.useRealTimers());

describe('going on duty', () => {
  it('everything on: server first, then tracking', async () => {
    expect(await duty().goOnDuty()).toBe('ok');
    expect(mockServer.updateDutyStatus.mock.calls).toEqual(ON);
    expect(duty()).toMatchObject({ isOnDuty: true, isTracking: true, backgroundTracking: true, stoppedByLocation: false });
    expect(isLocationLocked(duty())).toBe(false);
  });

  it.each<[string, LocationNeed[], boolean]>([
    ['location is switched off', ['gps'], true],
    ['allowed only while using the app', ['always'], true],
    ['only an approximate position', ['precise'], true],
    ['no permission at all', ['always', 'precise'], false],
  ])('%s: no duty, no system prompt, the server is not told', async (_n, missing, allowed) => {
    phone(missing, allowed);
    expect(await duty().goOnDuty()).toBe('location_needed');
    expect(duty().location).toMatchObject({ ready: false, missing, allowed });
    expect(isLocationLocked(duty())).toBe(true);
    expect(duty().isOnDuty).toBe(false);
    expect(mockServer.updateDutyStatus).not.toHaveBeenCalled();
    expect(Loc.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Loc.watchPositionAsync).not.toHaveBeenCalled();
  });

  it('server refuses: no tracking, the reason is shown', async () => {
    mockServer.updateDutyStatus.mockRejectedValue(new Error('Account not verified'));
    expect(await duty().goOnDuty()).toBe('error');
    expect(Loc.watchPositionAsync).not.toHaveBeenCalled();
    expect(duty()).toMatchObject({ isOnDuty: false, error: 'Account not verified' });
    duty().clearError();
    expect(duty().error).toBeNull();
  });

  it('background tracking that will not start is not fatal', async () => {
    Loc.startLocationUpdatesAsync.mockRejectedValue(new Error('no'));
    Loc.hasStartedLocationUpdatesAsync.mockResolvedValue(false);
    expect(await duty().goOnDuty()).toBe('ok');
    expect(duty()).toMatchObject({ isOnDuty: true, isTracking: true, backgroundTracking: false });
  });

  it('a second press while switching is ignored', async () => {
    useDutyStore.setState({ isSwitching: true });
    expect(await duty().goOnDuty()).toBe('error');
    expect(mockServer.updateDutyStatus).not.toHaveBeenCalled();
    useDutyStore.setState({ isSwitching: false });
  });

  it('an "off duty" still waiting on the phone is dropped and never reaches the server afterwards', async () => {
    await duty().goOnDuty();
    mockServer.updateDutyStatus.mockRejectedValue(noSignal());
    await duty().goOffDuty();
    expect(await offlineQueue.getQueueSize()).toBe(1);
    mockServer.updateDutyStatus.mockReset().mockResolvedValue(undefined);
    await duty().goOnDuty();
    await offlineQueue.processQueue(true);
    expect(mockServer.updateDutyStatus.mock.calls).toEqual(ON);
    expect(await offlineQueue.getQueueSize()).toBe(0);
  });
});

describe('a requirement is lost while on duty', () => {
  beforeEach(async () => {
    await duty().goOnDuty();
    mockServer.updateDutyStatus.mockClear();
  });

  it.each<[LocationNeed, string]>([
    ['gps', 'location_off'],
    ['always', 'location_not_always'],
    ['precise', 'location_not_precise'],
  ])('%s: duty ends by itself, the office hears "%s", the rider is told', async (need, reason) => {
    phone([need]);
    await pass(LOCATION_CHECK_MS);
    expect(duty()).toMatchObject({ isOnDuty: false, isTracking: false, stoppedByLocation: true });
    expect(isLocationLocked(duty())).toBe(true);
    expect(mockServer.updateDutyStatus.mock.calls).toEqual([[false, reason]]);
    expect(mockNotify.notifyInfo).toHaveBeenCalledTimes(1);
    // Nothing is sent or checked twice afterwards.
    await pass(HEARTBEAT_MS * 2);
    expect(mockServer.updateDutyStatus).toHaveBeenCalledTimes(1);
    expect(mockSocket.emitLocation).not.toHaveBeenCalled();
  });

  it('noticed at once when the watcher or the background task reports an error', async () => {
    phone(['gps']);
    phoneFails();
    await settle();
    expect(duty().isOnDuty).toBe(false);

    phone();
    await duty().goOnDuty();
    phone(['always']);
    await backgroundTask({ error: { code: 1, message: 'denied' } });
    await settle();
    expect(duty().isOnDuty).toBe(false);
  });

  it('an error with all settings in order changes nothing', async () => {
    phoneFails();
    await settle();
    expect(duty().isOnDuty).toBe(true);
  });

  it('settings that cannot be read are not taken for "switched off"', async () => {
    Loc.hasServicesEnabledAsync.mockRejectedValue(new Error('module busy'));
    await pass(LOCATION_CHECK_MS * 3);
    expect(duty().isOnDuty).toBe(true);
  });

  it('no signal: the reason waits on the phone and is sent later', async () => {
    mockServer.updateDutyStatus.mockRejectedValue(noSignal());
    phone(['gps']);
    await duty().checkLocation();
    await settle();
    expect(duty().isOnDuty).toBe(false);
    mockServer.updateDutyStatus.mockReset().mockResolvedValue(undefined);
    await offlineQueue.processQueue(true);
    expect(mockServer.updateDutyStatus.mock.calls).toEqual([[false, 'location_off']]);
  });

  it('back on: unlocked without a restart, but duty waits for his own press', async () => {
    phone(['gps']);
    await duty().checkLocation();
    await settle();
    mockServer.updateDutyStatus.mockClear();
    phone();
    await duty().checkLocation();
    expect(isLocationLocked(duty())).toBe(false);
    expect(duty()).toMatchObject({ isOnDuty: false, stoppedByLocation: true });
    expect(mockServer.updateDutyStatus).not.toHaveBeenCalled();
    expect(await duty().goOnDuty()).toBe('ok');
    expect(duty().stoppedByLocation).toBe(false);
  });

  it('on again while the "off" is still on its way: the server gets them in order', async () => {
    let arrive: () => void = () => undefined;
    mockServer.updateDutyStatus.mockImplementationOnce(() => new Promise<void>((r) => { arrive = r; }));
    phone(['gps']);
    await duty().checkLocation();
    phone();
    const on = duty().goOnDuty();
    await settle();
    expect(mockServer.updateDutyStatus).toHaveBeenCalledTimes(1);
    arrive();
    expect(await on).toBe('ok');
    expect(mockServer.updateDutyStatus.mock.calls).toEqual([[false, 'location_off'], [true]]);
  });
});

describe('positions', () => {
  beforeEach(() => duty().goOnDuty());

  it('the first at once, then when he moved; the accuracy goes along', async () => {
    phoneGives(position(12));
    await settle();
    phoneGives(position(12)); // same place
    phoneGives(position(60, 32.58)); // 1 km on, indoors
    phoneGives(position(300, 32.6)); // too rough to send, but shown
    await settle();
    expect(mockSocket.emitLocation.mock.calls).toEqual([['r1', 32.57, 74.07, 12], ['r1', 32.58, 74.07, 60]]);
    expect(duty().lastFix?.accuracy).toBe(300);
    expect(duty().lastSentAt).not.toBeNull();
  });

  it('a rider who waits in one place gives a sign of life every two minutes', async () => {
    phoneGives(position());
    await settle();
    // The phone says nothing new (he stands still, indoors).
    await pass(HEARTBEAT_MS + LOCATION_CHECK_MS);
    expect(mockSocket.emitLocation).toHaveBeenCalledTimes(2);
    // …but an old position is not passed off as today's.
    await pass(30 * 60_000);
    expect(mockSocket.emitLocation.mock.calls.length).toBeLessThan(8);
    // From then on only "still here", so the office does not end the duty as silent.
    expect(mockServer.stillAlive.mock.calls.length).toBeGreaterThan(5);
  });

  it('no live connection: over the normal route; not sent = tried again with the next one', async () => {
    mockSocket.emitLocation.mockReturnValue(false);
    mockServer.updateLocation.mockRejectedValueOnce(noSignal());
    phoneGives(position());
    await settle();
    expect(duty().lastSentAt).toBeNull();
    phoneGives(position());
    await settle();
    expect(mockServer.updateLocation.mock.calls).toEqual([[32.57, 74.07, 12], [32.57, 74.07, 12]]);
    expect(duty().lastSentAt).not.toBeNull();
  });
});

describe('going off duty', () => {
  beforeEach(async () => {
    await duty().goOnDuty();
    mockServer.updateDutyStatus.mockClear();
  });

  it('tells the server and stops both trackers', async () => {
    await duty().goOffDuty();
    expect(mockServer.updateDutyStatus.mock.calls).toEqual([[false]]);
    expect(Loc.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(duty()).toMatchObject({ isOnDuty: false, isTracking: false, backgroundTracking: false, stoppedByLocation: false });
  });

  it('offline: the change waits on the phone and tracking still stops', async () => {
    mockServer.updateDutyStatus.mockRejectedValue(noSignal());
    await duty().goOffDuty();
    expect(await offlineQueue.getQueueSize()).toBe(1);
    expect(duty().isOnDuty).toBe(false);
  });

  it('the server says no: still on duty, and still tracked', async () => {
    mockServer.updateDutyStatus.mockRejectedValue(new Error('Finish your task first'));
    await duty().goOffDuty();
    expect(duty()).toMatchObject({ isOnDuty: true, isTracking: true, error: 'Finish your task first' });
  });

  it('sign-out stops tracking without a server call', async () => {
    await duty().teardown();
    expect(mockServer.updateDutyStatus).not.toHaveBeenCalled();
    expect(duty()).toMatchObject({ isOnDuty: false, isTracking: false });
  });
});

describe('app start', () => {
  it('was off duty: makes sure no background task is left running', async () => {
    await duty().resume();
    expect(Loc.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(Loc.watchPositionAsync).not.toHaveBeenCalled();
  });

  it('was on duty: tracking goes on; the server is asked, not overruled', async () => {
    useDutyStore.setState({ isOnDuty: true });
    await duty().resume();
    expect(duty()).toMatchObject({ isOnDuty: true, isTracking: true, backgroundTracking: true });
    expect(mockServer.updateDutyStatus).not.toHaveBeenCalled();
  });

  it.each(['offline', 'on_leave'])('the office set him %s meanwhile: off duty here too, and told so', async (status) => {
    useDutyStore.setState({ isOnDuty: true });
    mockServer.getProfile.mockResolvedValue({ status });
    await duty().resume();
    expect(duty()).toMatchObject({ isOnDuty: false, isTracking: false });
    expect(mockNotify.notifyInfo).toHaveBeenCalledTimes(1);
    expect(mockServer.updateDutyStatus).not.toHaveBeenCalled();
  });

  it('no signal: he stays on duty', async () => {
    useDutyStore.setState({ isOnDuty: true });
    mockServer.getProfile.mockRejectedValue(noSignal());
    await duty().resume();
    expect(duty().isOnDuty).toBe(true);
  });

  it('location gone while the app was closed: off duty, the office is told', async () => {
    useDutyStore.setState({ isOnDuty: true });
    phone(['always']);
    await duty().resume();
    expect(duty()).toMatchObject({ isOnDuty: false, stoppedByLocation: true });
    expect(mockServer.updateDutyStatus.mock.calls).toEqual([[false, 'location_not_always']]);
    expect(Loc.watchPositionAsync).not.toHaveBeenCalled();
  });

  it('an old answer of the server does not end a duty that was started after asking', async () => {
    let answer: (p: { status: string }) => void = () => undefined;
    useDutyStore.setState({ isOnDuty: true });
    mockServer.getProfile.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    const asked = duty().followServer();
    await duty().goOffDuty();
    await duty().goOnDuty();
    answer({ status: 'offline' });
    await asked;
    expect(duty().isOnDuty).toBe(true);
  });

  it('only what must survive a restart is stored', async () => {
    await duty().goOnDuty();
    await settle();
    expect(JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.DUTY)) ?? '{}').state).toEqual({ isOnDuty: true, stoppedByLocation: false });
  });
});
