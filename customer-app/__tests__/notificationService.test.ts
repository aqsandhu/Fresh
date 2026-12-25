// W15 (round 10): push notifications — permission asked once, a refusal
// means no token, the token reaches the server, list shapes from old and new
// servers, failures reported (not a fake empty list).
const mockApi = { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() };
jest.mock('../src/services/api', () => ({ __esModule: true, get default() { return mockApi; } }));
jest.mock('@/lib/expoRuntime', () => ({ supportsRemotePush: () => true }));
const mockDevice = { isDevice: true };
jest.mock('expo-device', () => ({ get isDevice() { return mockDevice.isDevice; } }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: { eas: { projectId: 'proj-1' } } } } }));
const mockNotifications = {
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(async () => 'local-1'),
  cancelScheduledNotificationAsync: jest.fn(),
  cancelAllScheduledNotificationsAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  AndroidImportance: { MAX: 5 },
  setAutoServerRegistrationEnabledAsync: jest.fn(),
  unregisterForNotificationsAsync: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
  getLastNotificationResponse: jest.fn(),
  clearLastNotificationResponse: jest.fn(),
};
jest.mock('expo-notifications', () => mockNotifications);

import { Platform } from 'react-native';
import { notificationService } from '../src/services/notification.service';

beforeEach(() => jest.clearAllMocks());

describe('push registration', () => {
  it('already allowed → no second prompt, the token is returned', async () => {
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
    mockNotifications.getExpoPushTokenAsync.mockResolvedValue({ data: 'ExponentPushToken[abc]' });
    await expect(notificationService.getPushToken({ ask: true })).resolves.toEqual({ token: 'ExponentPushToken[abc]' });
    expect(mockNotifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('the customer says no → no token (nothing is registered)', async () => {
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'undetermined' });
    mockNotifications.requestPermissionsAsync.mockResolvedValue({ status: 'denied' });
    await expect(notificationService.getPushToken({ ask: true })).resolves.toEqual({ token: null, reason: 'blocked' });
    expect(mockNotifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
  });

  it('the token is sent to the server; a failure is reported, not thrown', async () => {
    mockApi.post.mockResolvedValueOnce({ data: { success: true, data: { message: 'ok' } } });
    await expect(notificationService.sendPushTokenToServer('tok')).resolves.toMatchObject({ success: true });
    expect(mockApi.post).toHaveBeenCalledWith('/notifications/register', { token: 'tok' });
    mockApi.post.mockRejectedValueOnce(new Error('down'));
    await expect(notificationService.sendPushTokenToServer('tok')).resolves.toMatchObject({ success: false });
  });
});

it('going quiet: Expo stops renewing the address first, then the phone gives it up', async () => {
  await notificationService.stopRemoteMessages();
  const { setAutoServerRegistrationEnabledAsync: auto, unregisterForNotificationsAsync: giveUp } = mockNotifications;
  expect(auto).toHaveBeenCalledWith(false);
  expect(giveUp).toHaveBeenCalledTimes(1);
  expect(auto.mock.invocationCallOrder[0]).toBeLessThan(giveUp.mock.invocationCallOrder[0]);
});

describe('Android', () => {
  const os = Platform.OS;
  beforeEach(() => { (Platform as { OS: string }).OS = 'android'; });
  afterEach(() => { (Platform as { OS: string }).OS = os; });

  it('makes a loud channel BEFORE asking (Android 13 shows no question without one)', async () => {
    const steps: string[] = [];
    mockNotifications.setNotificationChannelAsync.mockImplementation(async () => void steps.push('channel'));
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'undetermined' });
    mockNotifications.requestPermissionsAsync.mockImplementation(async () => { steps.push('ask'); return { status: 'granted' }; });
    mockNotifications.getExpoPushTokenAsync.mockImplementation(async () => { steps.push('token'); return { data: 'T' }; });
    await notificationService.getPushToken({ ask: true });
    expect(steps).toEqual(['channel', 'ask', 'token']);
    expect(mockNotifications.setNotificationChannelAsync).toHaveBeenCalledWith('default', expect.objectContaining({ importance: 5 }));
  });

  it('an Android virtual phone with Google Play gets messages too (testing); an iPhone simulator cannot', async () => {
    mockDevice.isDevice = false;
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
    mockNotifications.getExpoPushTokenAsync.mockResolvedValue({ data: 'T' });
    await expect(notificationService.getPushToken({ ask: true })).resolves.toEqual({ token: 'T' });
    (Platform as { OS: string }).OS = 'ios';
    await expect(notificationService.getPushToken({ ask: true })).resolves.toEqual({ token: null, reason: 'unsupported' });
    mockDevice.isDevice = true;
  });

  it('a quiet check never shows the permission question', async () => {
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'denied' });
    await expect(notificationService.getPushToken({ ask: false })).resolves.toEqual({ token: null, reason: 'blocked' });
    expect(mockNotifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('taps', () => {
  const tap = (identifier: string, data: object) => ({ notification: { request: { identifier, content: { data } } } });

  it('the tap that started the app is handed over, once', () => {
    let live: (r: unknown) => void = () => undefined;
    mockNotifications.addNotificationResponseReceivedListener.mockImplementation((fn) => { live = fn; return { remove: jest.fn() }; });
    mockNotifications.getLastNotificationResponse.mockReturnValue(tap('n1', { orderId: 'o1' }));
    const handler = jest.fn();
    notificationService.addNotificationResponseListener(handler);
    expect(handler).toHaveBeenCalledWith({ orderId: 'o1' });
    live(tap('n1', { orderId: 'o1' })); // Android reports the same tap to the listener too
    expect(handler).toHaveBeenCalledTimes(1);
    live(tap('n2', { orderId: 'o2' }));
    expect(handler).toHaveBeenLastCalledWith({ orderId: 'o2' });
    expect(mockNotifications.clearLastNotificationResponse).toHaveBeenCalled();
  });
});

describe('notification list', () => {
  it('reads both the old (plain list) and new ({ notifications }) server answers', async () => {
    mockApi.get.mockResolvedValueOnce({ data: { success: true, data: [{ id: 'n1' }] } });
    await expect(notificationService.getNotifications()).resolves.toMatchObject({ data: [{ id: 'n1' }] });
    mockApi.get.mockResolvedValueOnce({ data: { success: true, data: { notifications: [{ id: 'n2' }], unreadCount: 1 } } });
    await expect(notificationService.getNotifications()).resolves.toMatchObject({ data: [{ id: 'n2' }] });
  });

  it('a failed load says it failed (not a fake "no notifications")', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('down'));
    await expect(notificationService.getNotifications()).resolves.toEqual({ success: false, data: [] });
  });

  it('mark read / mark all / delete call the right endpoints and survive failures', async () => {
    mockApi.patch.mockResolvedValue({ data: { success: true } });
    mockApi.delete.mockResolvedValue({ data: { success: true } });
    await notificationService.markAsRead('n1');
    await notificationService.markAllAsRead();
    await notificationService.deleteNotification('n1');
    expect(mockApi.patch).toHaveBeenCalledWith('/notifications/n1/read');
    expect(mockApi.patch).toHaveBeenCalledWith('/notifications/read-all');
    expect(mockApi.delete).toHaveBeenCalledWith('/notifications/n1');
    mockApi.patch.mockRejectedValue(new Error('down'));
    await expect(notificationService.markAsRead('n1')).resolves.toMatchObject({ success: false });
  });

  it('local reminders can be scheduled and cancelled', async () => {
    await expect(notificationService.scheduleLocalNotification('Hi', 'Body', { seconds: 5 } as any)).resolves.toBe('local-1');
    await notificationService.cancelNotification('local-1');
    await notificationService.cancelAllNotifications();
    expect(mockNotifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('local-1');
    expect(mockNotifications.cancelAllScheduledNotificationsAsync).toHaveBeenCalled();
  });
});
