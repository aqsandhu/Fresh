// The PIN question before checkout: an account without a PIN is sent to choose
// one (it was asked for a PIN that does not exist and could never order), and a
// forgotten PIN has a way out.
import React from 'react';
import { Text } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

const mockNav = { navigate: jest.fn() };
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useNavigation: () => mockNav }));
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));
jest.mock('@services/auth.service', () => ({ __esModule: true, authService: { pinStatus: jest.fn() } }));
jest.mock('@components/auth/PinInput', () => {
  const { TextInput } = jest.requireActual('react-native');
  return { __esModule: true, default: ({ onComplete }: { onComplete: (p: string) => void }) => <TextInput testID="pin" onChangeText={onComplete} /> };
});
const mockAuth: Record<string, unknown> = {};
jest.mock('@store', () => ({ __esModule: true, useAuthStore: () => mockAuth }));

import PinReauthGate from '@components/auth/PinReauthGate';
const { authService } = require('@services/auth.service');

const DAY = 24 * 60 * 60 * 1000;
const gate = () => <PinReauthGate><Text>checkout page</Text></PinReauthGate>;
beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockAuth, {
    user: { id: 'u1', phone: '+923451234567' }, isAuthenticated: true, pinVerifiedAt: Date.now() - 4 * DAY,
    verifyWithPin: jest.fn(async () => undefined), sendOtp: jest.fn(async () => ({ userExists: true, channel: 'whatsapp' })),
  });
  authService.pinStatus.mockResolvedValue({ success: true, data: { exists: true, hasPin: true } });
});

it('just signed in → no question, and the server is not asked', () => {
  mockAuth.pinVerifiedAt = Date.now();
  expect(render(gate()).getByText('checkout page')).toBeTruthy();
  expect(authService.pinStatus).not.toHaveBeenCalled();
});

it('no PIN on the account → choose one; once chosen the page opens', async () => {
  authService.pinStatus.mockResolvedValue({ success: true, data: { exists: true, hasPin: false } });
  const s = render(gate());
  fireEvent.press(await s.findByText('Set your PIN'));
  expect(s.queryByTestId('pin')).toBeNull();
  expect(mockNav.navigate).toHaveBeenCalledWith('Auth', { screen: 'SetPin', params: { phone: '03451234567' } });
  mockAuth.pinVerifiedAt = Date.now(); // what authStore.setPin does
  s.rerender(gate());
  expect(await s.findByText('checkout page')).toBeTruthy();
});

it('a PIN exists (or the server cannot say) → it is asked, and the right one opens the page', async () => {
  authService.pinStatus.mockRejectedValue(new Error('offline'));
  const s = render(gate());
  await act(async () => undefined);
  await act(async () => { fireEvent.changeText(s.getByTestId('pin'), '4826'); });
  expect(mockAuth.verifyWithPin).toHaveBeenCalledWith('+923451234567', '4826');
  expect(s.getByText('checkout page')).toBeTruthy();
});

it('forgot PIN → a code, then a new PIN; a refusal is shown', async () => {
  const s = render(gate());
  await act(async () => { fireEvent.press(s.getByText(/Forgot PIN/)); });
  expect(mockAuth.sendOtp).toHaveBeenCalledWith('03451234567');
  expect(mockNav.navigate).toHaveBeenCalledWith('Auth', {
    screen: 'OTP', params: { phone: '03451234567', userExists: true, purpose: 'resetPin', channel: 'whatsapp' },
  });
  mockAuth.sendOtp = jest.fn(async () => { throw new Error('Please wait 30 seconds'); });
  s.rerender(gate());
  fireEvent.press(s.getByText(/Forgot PIN/));
  await waitFor(() => expect(s.getByText('Please wait 30 seconds')).toBeTruthy());
});
