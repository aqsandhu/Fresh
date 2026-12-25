// Forgotten password by one-time code (WhatsApp → SMS) — Dec 2026.
import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('axios', () => {
  const actual = jest.requireActual('axios');
  return {
    ...actual,
    __esModule: true,
    default: {
      ...actual.default,
      create: () => ({
        get: (...args: unknown[]) => mockGet(...args),
        post: (...args: unknown[]) => mockPost(...args),
        interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
      }),
      isAxiosError: actual.isAxiosError,
    },
    isAxiosError: actual.isAxiosError,
  };
});

import ForgotPasswordScreen from '../src/screens/auth/ForgotPasswordScreen';
import { passwordResetService } from '../src/services/passwordReset.service';

const axiosError = (status: number | null, message?: string) =>
  Object.assign(new Error('Request failed'), {
    isAxiosError: true,
    response: status === null ? undefined : { status, data: { message } },
  });

const navigation = { navigate: jest.fn(), goBack: jest.fn() };
const screen = (phone?: string) =>
  render(<ForgotPasswordScreen navigation={navigation as never} route={{ key: 'k', name: 'ForgotPassword', params: phone ? { phone } : undefined } as never} />);

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  navigation.navigate.mockReset();
  navigation.goBack.mockReset();
});

describe('passwordResetService', () => {
  it('the link is offered only when the server says a real code can be sent', async () => {
    mockGet.mockResolvedValueOnce({ data: { data: { passwordResetByCode: true } } });
    expect(await passwordResetService.isAvailable()).toBe(true);
    expect(mockGet).toHaveBeenCalledWith('/rider/auth-options');
    mockGet.mockResolvedValueOnce({ data: { data: { passwordResetByCode: false } } });
    expect(await passwordResetService.isAvailable()).toBe(false);
  });

  it('an older server (401 / 404) or no internet simply means "not offered" — never an error', async () => {
    mockGet.mockRejectedValueOnce(axiosError(401, 'Authentication required'));
    expect(await passwordResetService.isAvailable()).toBe(false);
    mockGet.mockRejectedValueOnce(axiosError(404));
    expect(await passwordResetService.isAvailable()).toBe(false);
    mockGet.mockRejectedValueOnce(axiosError(null));
    expect(await passwordResetService.isAvailable()).toBe(false);
  });

  it("passes the server's own message on (service not live, too many tries)", async () => {
    mockPost.mockRejectedValueOnce(axiosError(503, 'Password reset by code is not available yet.'));
    await expect(passwordResetService.requestCode('03001234567')).rejects.toThrow('Password reset by code is not available yet.');
    mockPost.mockRejectedValueOnce(axiosError(null));
    await expect(passwordResetService.resetPassword('03001234567', '123456', 'NewPass123')).rejects.toThrow('Check your internet connection');
  });
});

describe('ForgotPasswordScreen', () => {
  it('step 1 checks the number before anything is sent', async () => {
    const { getByTestId, getByText } = screen();
    fireEvent.press(getByTestId('forgot-send'));
    expect(getByText('Enter your phone number')).toBeTruthy();
    fireEvent.changeText(getByTestId('forgot-phone'), '12345');
    fireEvent.press(getByTestId('forgot-send'));
    expect(getByText('Enter a valid Pakistani mobile number')).toBeTruthy();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('sends the code, then changes the password and returns to sign-in with a notice', async () => {
    mockPost.mockResolvedValueOnce({ data: { data: { resendInSec: 45 } } }); // start
    mockPost.mockResolvedValueOnce({ data: { data: { ok: true } } }); // reset
    const { getByTestId, findByTestId } = screen('0300-1234567');

    fireEvent.press(getByTestId('forgot-send'));
    await findByTestId('forgot-code');
    expect(mockPost).toHaveBeenCalledWith('/rider/forgot-password/start', { phone: '03001234567' });

    fireEvent.changeText(getByTestId('forgot-code'), '48 29 13'); // spaces are dropped
    fireEvent.changeText(getByTestId('forgot-password'), 'NewPass123');
    fireEvent.changeText(getByTestId('forgot-confirm'), 'NewPass123');
    await act(async () => { fireEvent.press(getByTestId('forgot-submit')); });

    expect(mockPost).toHaveBeenLastCalledWith('/rider/forgot-password/reset', {
      phone: '03001234567', code: '482913', newPassword: 'NewPass123',
    });
    expect(navigation.navigate).toHaveBeenCalledWith('Login', { notice: 'Password changed. Sign in with your new password.' });
  });

  it('step 2 refuses a short code, a short password and two different passwords — nothing is sent', async () => {
    mockPost.mockResolvedValueOnce({ data: { data: { resendInSec: 45 } } });
    const { getByTestId, findByTestId, getByText } = screen('03001234567');
    fireEvent.press(getByTestId('forgot-send'));
    await findByTestId('forgot-code');

    fireEvent.changeText(getByTestId('forgot-code'), '123');
    fireEvent.changeText(getByTestId('forgot-password'), 'short');
    fireEvent.press(getByTestId('forgot-submit'));
    expect(getByText('Enter the 6-digit code')).toBeTruthy();
    expect(getByText('Password must be at least 8 characters')).toBeTruthy();

    fireEvent.changeText(getByTestId('forgot-code'), '123456');
    fireEvent.changeText(getByTestId('forgot-password'), 'NewPass123');
    fireEvent.changeText(getByTestId('forgot-confirm'), 'NewPass124');
    fireEvent.press(getByTestId('forgot-submit'));
    expect(getByText('The two passwords are not the same')).toBeTruthy();
    expect(mockPost).toHaveBeenCalledTimes(1); // only the "send code" call
  });

  it('a wrong code shows the server message and stays on the screen', async () => {
    mockPost.mockResolvedValueOnce({ data: { data: { resendInSec: 45 } } });
    mockPost.mockRejectedValueOnce(axiosError(400, 'The code is wrong or has expired. Please request a new one.'));
    const { getByTestId, findByTestId, findByText } = screen('03001234567');
    fireEvent.press(getByTestId('forgot-send'));
    await findByTestId('forgot-code');
    fireEvent.changeText(getByTestId('forgot-code'), '000000');
    fireEvent.changeText(getByTestId('forgot-password'), 'NewPass123');
    fireEvent.changeText(getByTestId('forgot-confirm'), 'NewPass123');
    fireEvent.press(getByTestId('forgot-submit'));
    expect(await findByText('The code is wrong or has expired. Please request a new one.')).toBeTruthy();
    expect(navigation.navigate).not.toHaveBeenCalled();
  });

  it('resend waits for the countdown, then offers WhatsApp again or SMS', async () => {
    jest.useFakeTimers();
    try {
      mockPost.mockResolvedValue({ data: { data: { resendInSec: 2 } } });
      const { getByTestId, findByTestId, queryByTestId, getByText } = screen('03001234567');
      fireEvent.press(getByTestId('forgot-send'));
      await findByTestId('forgot-code');
      expect(queryByTestId('forgot-resend')).toBeNull();
      expect(getByText('You can ask for a new code in 2s')).toBeTruthy();

      await act(async () => { jest.advanceTimersByTime(1000); });
      await act(async () => { jest.advanceTimersByTime(1000); });
      await waitFor(() => expect(queryByTestId('forgot-resend-sms')).toBeTruthy());

      await act(async () => { fireEvent.press(getByTestId('forgot-resend-sms')); });
      expect(mockPost).toHaveBeenLastCalledWith('/rider/forgot-password/start', { phone: '03001234567', channel: 'sms' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('a failed send (service off on the server) explains itself on step 1', async () => {
    mockPost.mockRejectedValueOnce(axiosError(503, 'Password reset by code is not available yet. Please ask the Fresh Bazar office to reset your password.'));
    const { getByTestId, findByText, queryByTestId } = screen('03001234567');
    fireEvent.press(getByTestId('forgot-send'));
    expect(await findByText(/not available yet/)).toBeTruthy();
    expect(queryByTestId('forgot-code')).toBeNull();
  });

  it('without codes the office is asked; the screen never says whether the number is a rider', async () => {
    mockPost.mockResolvedValueOnce({ data: { data: { ok: true } } });
    const { getByTestId, findByText, queryByTestId } = render(
      <ForgotPasswordScreen navigation={navigation as never} route={{ key: 'k', name: 'ForgotPassword', params: { phone: '0300-1234567', byCode: false } } as never} />
    );
    fireEvent.press(getByTestId('forgot-send'));
    expect(await findByText(/If 0300-1234567 is a rider account, the office has been told/)).toBeTruthy();
    expect(mockPost).toHaveBeenCalledWith('/rider/forgot-password/request', { phone: '03001234567' });
    expect(queryByTestId('forgot-code')).toBeNull();
    fireEvent.press(getByTestId('forgot-office-done'));
    expect(navigation.navigate).toHaveBeenCalledWith('Login');
  });

  it('no internet while asking the office: says so and can be tried again', async () => {
    mockPost.mockRejectedValueOnce(axiosError(null));
    const { getByTestId, findByText } = screen('03001234567');
    fireEvent.press(getByTestId('forgot-ask-office')); // codes on, but none arrived
    fireEvent.press(getByTestId('forgot-send'));
    expect(await findByText('Check your internet connection')).toBeTruthy();
    expect(getByTestId('forgot-send')).toBeTruthy();
  });

  it('Back on step 1 returns to sign-in', () => {
    const { getByTestId } = screen();
    fireEvent.press(getByTestId('forgot-back'));
    expect(navigation.goBack).toHaveBeenCalled();
  });
});
