// Point 5 of the owner's list: the door picture can be taken with the camera
// or chosen from the gallery, and the camera permission is asked for only when
// "Take photo" is pressed.
import React from 'react';
import { Alert, Linking } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

const mockAsk = jest.fn();
const mockShoot = jest.fn();
let mockPermission: { granted: boolean; canAskAgain?: boolean } | null = { granted: false, canAskAgain: true };
jest.mock('expo-camera', () => {
  const { View } = jest.requireActual('react-native');
  return {
    CameraView: jest.requireActual('react').forwardRef((props: object, ref: unknown) => {
      jest.requireActual('react').useImperativeHandle(ref, () => ({ takePictureAsync: mockShoot }));
      return <View testID="camera" {...props} />;
    }),
    useCameraPermissions: () => [mockPermission, mockAsk],
  };
});
jest.mock('@/lib/pickDoorPhoto', () => ({ pickDoorPhotoFromLibrary: jest.fn() }));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(async () => ({ uri: 'file:///small.jpg' })),
  SaveFormat: { JPEG: 'jpeg' },
}));

import { DoorPhotoField } from '@components/address/DoorPhotoField';
import { shrinkStep } from '@/lib/doorPhotoFile';
const { pickDoorPhotoFromLibrary } = require('@/lib/pickDoorPhoto');
const { manipulateAsync } = require('expo-image-manipulator');

beforeEach(() => {
  jest.clearAllMocks();
  mockPermission = { granted: false, canAskAgain: true };
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

describe('DoorPhotoField', () => {
  it('shows both ways, and asks for nothing by itself', () => {
    const s = render(<DoorPhotoField value={null} onChange={jest.fn()} />);
    expect(s.getByText('Take photo')).toBeTruthy();
    expect(s.getByText('Gallery')).toBeTruthy();
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it('the gallery never asks for the camera', async () => {
    pickDoorPhotoFromLibrary.mockResolvedValue({ uri: 'file:///g.jpg', width: 800, height: 600 });
    const onChange = jest.fn();
    const s = render(<DoorPhotoField value={null} onChange={onChange} />);
    fireEvent.press(s.getByText('Gallery'));
    fireEvent.press(await s.findByText('Use full photo'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('file:///small.jpg'));
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it('Take photo asks once, opens the live camera and gives back a small picture', async () => {
    mockAsk.mockResolvedValue({ granted: true });
    mockShoot.mockResolvedValue({ uri: 'file:///big.jpg', width: 3000, height: 4000 });
    const onChange = jest.fn();
    const s = render(<DoorPhotoField value={null} onChange={onChange} />);
    fireEvent.press(s.getByText('Take photo'));
    const camera = await s.findByTestId('camera');
    act(() => camera.props.onCameraReady());
    fireEvent.press(s.getByLabelText('Take photo'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('file:///small.jpg'));
    expect(mockAsk).toHaveBeenCalledTimes(1);
    expect(manipulateAsync).toHaveBeenCalledWith('file:///big.jpg', [{ resize: { height: 1280 } }], expect.anything());
    expect(s.queryByTestId('camera')).toBeNull();
  });

  it('refused for good: says so and leads to the phone settings', async () => {
    mockAsk.mockResolvedValue({ granted: false, canAskAgain: false });
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    const s = render(<DoorPhotoField value={null} onChange={jest.fn()} />);
    fireEvent.press(s.getByText('Take photo'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
    expect(s.queryByTestId('camera')).toBeNull();
    const buttons = (Alert.alert as jest.Mock).mock.calls[0][2];
    buttons.find((b: { text: string }) => b.text === 'Open settings').onPress();
    expect(settings).toHaveBeenCalled();
  });

  it('a failed shot is told on the camera screen; the customer can try again', async () => {
    mockPermission = { granted: true };
    mockShoot.mockRejectedValueOnce(new Error('busy'));
    const s = render(<DoorPhotoField value={null} onChange={jest.fn()} />);
    fireEvent.press(s.getByText('Take photo'));
    act(() => s.getByTestId('camera').props.onCameraReady());
    fireEvent.press(s.getByLabelText('Take photo'));
    expect(await s.findByText(/could not be taken/)).toBeTruthy();
  });

  it('only a NEW photo can be removed (the server keeps the saved one)', () => {
    const s = render(<DoorPhotoField value="https://x/door.jpg" onChange={jest.fn()} />);
    expect(s.queryByText('Remove photo')).toBeNull();
    s.rerender(<DoorPhotoField value="file:///small.jpg" onChange={jest.fn()} />);
    expect(s.getByText('Remove photo')).toBeTruthy();
  });

  it('small pictures are not blown up', () => {
    expect(shrinkStep(800, 600)).toEqual([]);
    expect(shrinkStep(4000, 3000)).toEqual([{ resize: { width: 1280 } }]);
  });
});
