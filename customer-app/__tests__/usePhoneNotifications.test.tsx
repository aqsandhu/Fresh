// Phone notifications follow the sign-in: every sign-in registers the phone
// (a new PIN takes all phones off the list), signed out finishes what is owed.
import { renderHook, act } from '@testing-library/react-native';

const mockRegister = jest.fn(async () => 'on');
const mockReset = jest.fn();
const mockFinish = jest.fn(async () => true);
let mockNet: (s: object) => void = () => undefined;
jest.mock('@/lib/pushRegistration', () => ({
  registerThisPhone: (o: unknown) => (mockRegister as jest.Mock)(o), resetPushState: () => mockReset(), getPushState: () => 'on', silenceThisPhone: jest.fn(),
}));
jest.mock('@/lib/pendingSignOut', () => ({ ...jest.requireActual('@/lib/pendingSignOut'), finishPendingSignOut: () => mockFinish() }));
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true, default: { addEventListener: (fn: (s: object) => void) => { mockNet = fn; return () => { mockNet = () => undefined; }; } },
}));
jest.mock('@services/notification.service', () => ({ notificationService: { addPushTokenListener: () => () => undefined } }));
jest.mock('@store', () => ({ useAuthStore: jest.requireActual('../src/store/authStore').useAuthStore }));
jest.mock('@services/socket.service', () => ({ socketService: { disconnect: jest.fn(), updateAuthToken: jest.fn() } }));

import { usePhoneNotifications } from '@/hooks/usePhoneNotifications';
import { useAuthStore } from '@/store/authStore';

const signedIn = (id: string, at: number) =>
  act(() => useAuthStore.setState({ user: { id } as never, isAuthenticated: true, pinVerifiedAt: at }));

it('registers after sign-in, after a new PIN on the same account, and for another account without a sign-out between', () => {
  useAuthStore.setState({ user: null, isAuthenticated: false, pinVerifiedAt: null });
  renderHook(() => usePhoneNotifications());
  expect(mockRegister).not.toHaveBeenCalled();
  signedIn('u1', 1);
  expect(mockRegister).toHaveBeenCalledTimes(1);
  signedIn('u1', 2); // forgot PIN in checkout: isAuthenticated never changed
  expect(mockRegister).toHaveBeenCalledTimes(2);
  signedIn('u2', 2);
  expect(mockRegister).toHaveBeenCalledTimes(3);
});

it('signed out: an owed sign-out is finished when the internet is there', () => {
  useAuthStore.setState({ user: null, isAuthenticated: false, pinVerifiedAt: null });
  renderHook(() => usePhoneNotifications());
  mockFinish.mockClear();
  mockNet({ isConnected: false });
  expect(mockFinish).not.toHaveBeenCalled();
  mockNet({ isConnected: true, isInternetReachable: true });
  expect(mockFinish).toHaveBeenCalledTimes(1);
});
