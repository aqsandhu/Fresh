import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

// BrandLogo fetches the brand image over the network — stub it.
jest.mock('../src/components/BrandLogo', () => ({
  BrandLogo: () => null,
}));

const mockLogin = jest.fn();
jest.mock('../src/store/authStore', () => {
  const state = {
    login: (...args: unknown[]) => mockLogin(...args),
    isLoading: false,
    error: null,
    clearError: jest.fn(),
    sessionEndReason: null,
    clearSessionEndReason: jest.fn(),
  };
  const useAuthStore = (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state);
  useAuthStore.getState = () => state;
  return { useAuthStore };
});

const mockIsAvailable = jest.fn();
jest.mock('../src/services/passwordReset.service', () => ({
  passwordResetService: { isAvailable: (...args: unknown[]) => mockIsAvailable(...args) },
}));

import LoginScreen from '../src/screens/auth/LoginScreen';

describe('Rider LoginScreen', () => {
  beforeEach(() => {
    mockLogin.mockReset();
    mockIsAvailable.mockReset().mockResolvedValue(false);
  });

  // Forgotten password by one-time code (Dec 2026): the link exists only
  // while the server can send a real WhatsApp / SMS code.
  describe('"Forgot password?"', () => {
    const navigation = { navigate: jest.fn(), setParams: jest.fn() } as never;

    it('is hidden while the code service is off (today: OTP bypass)', async () => {
      const { queryByTestId } = render(<LoginScreen navigation={navigation} />);
      await waitFor(() => expect(mockIsAvailable).toHaveBeenCalled());
      expect(queryByTestId('login-forgot')).toBeNull();
    });

    it('appears when the server can send codes, and carries the typed number over', async () => {
      mockIsAvailable.mockResolvedValue(true);
      const { findByTestId, getByTestId } = render(<LoginScreen navigation={navigation} />);
      fireEvent.changeText(getByTestId('login-phone'), '03001234567');
      fireEvent.press(await findByTestId('login-forgot'));
      expect((navigation as { navigate: jest.Mock }).navigate).toHaveBeenCalledWith('ForgotPassword', { phone: '03001234567' });
    });

    it('after a reset the sign-in screen says the password was changed', async () => {
      const route = { params: { notice: 'Password changed. Sign in with your new password.' } } as never;
      const { getByText } = render(<LoginScreen navigation={navigation} route={route} />);
      expect(getByText('Password changed. Sign in with your new password.')).toBeTruthy();
      await waitFor(() => expect(mockIsAvailable).toHaveBeenCalled());
    });
  });

  it('renders the form', () => {
    const { getByTestId, getByText } = render(<LoginScreen />);
    expect(getByTestId('login-phone')).toBeTruthy();
    expect(getByTestId('login-password')).toBeTruthy();
    expect(getByText('Sign in')).toBeTruthy();
  });

  it('validates before calling login', async () => {
    const { getByTestId, getByText } = render(<LoginScreen />);
    fireEvent.press(getByTestId('login-submit'));
    expect(getByText('Enter your phone number')).toBeTruthy();
    expect(getByText('Enter your password')).toBeTruthy();
    expect(mockLogin).not.toHaveBeenCalled();

    fireEvent.changeText(getByTestId('login-phone'), '0300-1234567');
    fireEvent.changeText(getByTestId('login-password'), 'secret12');
    fireEvent.press(getByTestId('login-submit'));
    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith({ phone: '03001234567', password: 'secret12' }));
  });
});
