// Point 10 of the owner's list: phone notifications. Why a phone gets none is
// now known (and shown in Settings) instead of being swallowed.
const mockService = { getPushToken: jest.fn(), sendPushTokenToServer: jest.fn(), stopRemoteMessages: jest.fn(async () => undefined) };
const mockFinish = jest.fn(async () => true);
jest.mock('@/lib/pendingSignOut', () => ({ finishPendingSignOut: () => mockFinish() }));
jest.mock('@services/notification.service', () => ({ get notificationService() { return mockService; } }));

import { getPushState, registerThisPhone, resetPushState, silenceThisPhone } from '@/lib/pushRegistration';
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

it('a sign-out still owed to the server goes first; until then the phone is not registered', async () => {
  // Afterwards it would take this phone off the list again for the same customer.
  mockFinish.mockResolvedValueOnce(false);
  await expect(registerThisPhone({ ask: true })).resolves.toBe('offline'); // = tried again later
  expect(mockService.getPushToken).not.toHaveBeenCalled();
});

it('signing in right after an offline sign-out waits until the old address is gone', async () => {
  const steps: string[] = [];
  let gone: () => void = () => undefined;
  mockService.stopRemoteMessages.mockImplementationOnce(async () => {
    await new Promise<void>((r) => { gone = r; });
    steps.push('old address gone');
    return undefined;
  });
  mockService.getPushToken.mockImplementation(async () => { steps.push('new address'); return { token: 'T2' }; });
  mockService.sendPushTokenToServer.mockResolvedValue({ success: true });
  void silenceThisPhone();
  const registered = registerThisPhone({ ask: true });
  await new Promise((r) => setTimeout(r, 0));
  gone();
  await expect(registered).resolves.toBe('on');
  expect(steps).toEqual(['old address gone', 'new address']);
});

it('a phone that cannot give up its address right now does not break the sign-out', async () => {
  mockService.stopRemoteMessages.mockRejectedValueOnce(new Error('SERVICE_NOT_AVAILABLE'));
  await expect(silenceThisPhone()).resolves.toBeUndefined();
});
