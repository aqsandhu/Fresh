// The address list and the profile form: nothing is deleted by one tap, a
// failure is shown, and "saved" is never said when nothing was saved.
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

const mockNav = { navigate: jest.fn(), goBack: jest.fn() };
const mockFocus: { cb?: () => void } = {};
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => mockNav,
  useFocusEffect: (cb: () => void) => { mockFocus.cb = cb; },
}));
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));
jest.mock('@/context/CityContext', () => ({ useCityContext: () => ({ selectedCity: { id: 'c1', name: 'Gujrat' } }) }));
jest.mock('@services/address.service', () => ({
  addressService: { getAddresses: jest.fn(), deleteAddress: jest.fn(), setDefaultAddress: jest.fn() },
}));
jest.mock('@services/auth.service', () => ({ authService: { updateProfile: jest.fn() } }));
const mockUpdateUser = jest.fn();
jest.mock('@store', () => ({
  useAuthStore: () => ({ user: { id: 'u1', fullName: 'Ali', phone: '+923001234567' }, updateUser: mockUpdateUser }),
}));

import { MyAddressesScreen } from '@screens/profile/MyAddressesScreen';
import { EditProfileScreen } from '@screens/profile/EditProfileScreen';
const { addressService } = require('@services/address.service');
const { authService } = require('@services/auth.service');
const Toast = require('react-native-toast-message').default;

const home = { id: 'a1', label: 'home', fullAddress: 'House 5, Gujrat', city: 'Gujrat', isDefault: true };

beforeEach(() => {
  jest.clearAllMocks();
  addressService.getAddresses.mockResolvedValue({ success: true, data: [home] });
});

describe('MyAddressesScreen', () => {
  it('delete asks first, and a refusal by the server is shown', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    addressService.deleteAddress.mockRejectedValue({ message: 'Address is used by an order' });
    const s = render(<MyAddressesScreen />);
    fireEvent.press(await s.findByLabelText('Delete address'));
    expect(addressService.deleteAddress).not.toHaveBeenCalled();
    alert.mock.calls[0][2]!.find((b) => b.text === 'Delete')!.onPress!();
    await waitFor(() => expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ text1: 'Address is used by an order' })));
  });

  it('coming back from "Add address" shows the new one', async () => {
    const s = render(<MyAddressesScreen />);
    await s.findByText('House 5, Gujrat');
    addressService.getAddresses.mockResolvedValue({ success: true, data: [home, { ...home, id: 'a2', fullAddress: 'Shop 9, Gujrat' }] });
    mockFocus.cb?.();
    expect(await s.findByText('Shop 9, Gujrat')).toBeTruthy();
  });
});

describe('EditProfileScreen', () => {
  it('opens with the name and saves the new one', async () => {
    authService.updateProfile.mockResolvedValue({ success: true, data: { full_name: 'Ali Khan' } });
    const s = render(<EditProfileScreen />);
    fireEvent.changeText(s.getByDisplayValue('Ali'), ' Ali Khan ');
    fireEvent.press(s.getByText('Save Changes'));
    await waitFor(() => expect(mockUpdateUser).toHaveBeenCalledWith(expect.objectContaining({ full_name: 'Ali Khan' })));
    expect(mockNav.goBack).toHaveBeenCalled();
  });

  it('without internet it says the change was not saved, and keeps the form', async () => {
    authService.updateProfile.mockRejectedValue(new Error('Network Error'));
    const s = render(<EditProfileScreen />);
    fireEvent.press(s.getByText('Save Changes'));
    await waitFor(() => expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })));
    expect(mockUpdateUser).not.toHaveBeenCalled();
    expect(mockNav.goBack).not.toHaveBeenCalled();
  });

  it('an empty name is refused', () => {
    const s = render(<EditProfileScreen />);
    fireEvent.changeText(s.getByDisplayValue('Ali'), '  ');
    fireEvent.press(s.getByText('Save Changes'));
    expect(s.getByText('Name is required')).toBeTruthy();
    expect(authService.updateProfile).not.toHaveBeenCalled();
  });
});
