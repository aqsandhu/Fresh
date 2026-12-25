// Point 10 of the owner's list: phone notifications. Why a phone gets none is
// now known (and shown in Settings) instead of being swallowed.
const mockService = { getPushToken: jest.fn(), sendPushTokenToServer: jest.fn() };
jest.mock('@services/notification.service', () => ({ get notificationService() { return mockService; } }));

import { getPushState, registerThisPhone, resetPushState } from '@/lib/pushRegistration';
import { getRegisteredPushToken } from '@/lib/pushToken';

beforeEach(() => {
  mockService.getPushToken.mockReset();
  mockService.sendPushTokenToServer.mockReset();
  resetPushState();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

it('registered: the token is on the server and remembered for sign-out', async () => {
  mockService.getPushToken.mockResolvedValue({ token: 'T1' });
  mockService.sendPushTokenToServer.mockResolvedValue({ success: true });
  await expect(registerThisPhone({ ask: true })).resolves.toBe('on');
  expect(await getRegisteredPushToken()).toBe('T1');
});

it('the server was not reached → offline, so it is tried again', async () => {
  mockService.getPushToken.mockResolvedValue({ token: 'T1' });
  mockService.sendPushTokenToServer.mockResolvedValue({ success: false });
  await expect(registerThisPhone({ ask: true })).resolves.toBe('offline');
  expect(getPushState()).toBe('offline');
});

it('permission refused → blocked', async () => {
  mockService.getPushToken.mockResolvedValue({ token: null, reason: 'blocked' });
  await expect(registerThisPhone({ ask: false })).resolves.toBe('blocked');
  expect(mockService.sendPushTokenToServer).not.toHaveBeenCalled();
});

it('a build without the Firebase file is told apart from no internet', async () => {
  mockService.getPushToken.mockRejectedValueOnce(
    new Error('Default FirebaseApp is not initialized in this process com.freshbazar.customer. Make sure to call FirebaseApp.initializeApp(Context) first.')
  );
  await expect(registerThisPhone({ ask: true })).resolves.toBe('not-set-up');
  mockService.getPushToken.mockRejectedValueOnce(new Error('Network request failed'));
  await expect(registerThisPhone({ ask: true })).resolves.toBe('offline');
});

it('two calls at once register once', async () => {
  mockService.getPushToken.mockResolvedValue({ token: 'T1' });
  mockService.sendPushTokenToServer.mockResolvedValue({ success: true });
  await Promise.all([registerThisPhone({ ask: true }), registerThisPhone({ ask: false })]);
  expect(mockService.getPushToken).toHaveBeenCalledTimes(1);
});
