// Sound and pop-up settings of this computer, inside the notification bell.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SoundSettings } from '@/components/notifications/SoundSettings';
import { getSoundState } from '@/lib/alarmSound';

const setNotification = (value: unknown) => { (global as unknown as { Notification?: unknown }).Notification = value; };
afterEach(() => { delete (global as unknown as { Notification?: unknown }).Notification; });

it('sound on/off and volume', () => {
  render(<SoundSettings />);
  fireEvent.change(screen.getByRole('slider', { name: 'Sound volume' }), { target: { value: '0.6' } });
  expect(getSoundState().volume).toBe(0.6);
  fireEvent.click(screen.getByRole('button', { name: 'Sound on' }));
  expect(getSoundState().enabled).toBe(false);
  expect(screen.getByRole('slider')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Sound off' }));
  expect(getSoundState().enabled).toBe(true);
  expect(screen.queryByRole('button', { name: /pop-ups/ })).toBeNull(); // this browser has none
});

it('the browser is asked for pop-ups only when the button is pressed', async () => {
  const N = { permission: 'default', requestPermission: jest.fn(async () => { N.permission = 'denied'; }) };
  setNotification(N);
  render(<SoundSettings />);
  expect(N.requestPermission).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /pop-ups/ })); });
  expect(N.requestPermission).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Pop-ups are blocked/)).toBeInTheDocument();
});
