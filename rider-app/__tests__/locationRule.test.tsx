// What the rider sees of the location rule: what is missing with one button for
// each step and a way out, new orders locked without it — and an order he
// already has in hand always goes on, or its cash would never be recorded.
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockTaskId = 'new';
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ goBack: mockGoBack, navigate: mockNavigate }),
  useRoute: () => ({ params: { taskId: mockTaskId } }),
}));
const mockSetup = jest.fn();
jest.mock('../src/navigation/navigationUtils', () => ({
  ...jest.requireActual('../src/navigation/navigationUtils'),
  navigateToLocationSetup: () => mockSetup(),
}));
jest.mock('../src/services/socket.service', () => {
  const s = { connect: jest.fn(), disconnect: jest.fn(), on: jest.fn(), off: jest.fn(), subscribeToOrder: jest.fn(), unsubscribeFromOrder: jest.fn(), emitLocation: jest.fn(() => true) };
  return { __esModule: true, default: s, socketService: s };
});
const mockOpenNavigation = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../src/utils/helpers', () => ({ ...jest.requireActual('../src/utils/helpers'), openNavigation: (...a: unknown[]) => mockOpenNavigation(...a) }));

import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import authService from '../src/services/auth.service';
import { useDutyStore } from '../src/store/dutyStore';
import { useTaskStore } from '../src/store/taskStore';
import HomeScreen from '../src/screens/home/HomeScreen';
import LocationSetupScreen from '../src/screens/location/LocationSetupScreen';
import TaskDetailScreen from '../src/screens/tasks/TaskDetailScreen';
import type { LocationNeed, Task } from '../src/types';

const Loc = Location as unknown as Record<string, jest.Mock>;
const phone = (missing: LocationNeed[] = [], allowed = true) => {
  Loc.hasServicesEnabledAsync.mockResolvedValue(!missing.includes('gps'));
  Loc.getForegroundPermissionsAsync.mockResolvedValue({ status: allowed ? 'granted' : 'denied', android: { accuracy: missing.includes('precise') ? 'coarse' : 'fine' } });
  Loc.getBackgroundPermissionsAsync.mockResolvedValue({ status: missing.includes('always') ? 'denied' : 'granted' });
};
const task = (id: string, status: Task['status']) =>
  ({ id, type: 'delivery', status, orderId: `o-${id}`, orderNumber: `FB-${id}`, address: 'Street 1', location: { latitude: 32.5, longitude: 74 }, codAmount: 500, items: [] }) as unknown as Task;
const NEW = task('new', 'assigned');
const IN_HAND = task('mine', 'in_progress');
const markPickedUp = jest.fn(async () => ({ ...NEW, status: 'in_progress' }) as Task);
const show = async (screenToShow: React.ReactElement) => {
  await act(async () => {
    await useDutyStore.getState().checkLocation();
  });
  render(screenToShow);
  await act(async () => undefined);
};
const press = (el: Parameters<typeof fireEvent.press>[0]) => act(async () => void fireEvent.press(el));

beforeEach(async () => {
  jest.restoreAllMocks();
  await useDutyStore.getState().teardown();
  jest.clearAllMocks();
  phone();
  Loc.watchPositionAsync.mockResolvedValue({ remove: jest.fn() });
  Loc.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'granted' });
  Loc.requestBackgroundPermissionsAsync.mockResolvedValue({ status: 'granted' });
  jest.spyOn(authService, 'updateDutyStatus').mockResolvedValue(undefined);
  jest.spyOn(authService, 'getProfile').mockResolvedValue({ status: 'available' } as never);
  markPickedUp.mockClear();
  useTaskStore.setState({
    activeTasks: [IN_HAND, NEW],
    markPickedUp,
    fetchTaskById: async (id) => (id === 'mine' ? IN_HAND : NEW),
  });
});

describe('"Turn on location to start work"', () => {
  it('each missing thing with its own button; "Not now" leaves; it says what still works', async () => {
    phone(['gps', 'always']);
    await show(<LocationSetupScreen />);
    expect(screen.getByTestId('location-gps-missing')).toBeTruthy();
    expect(screen.getByTestId('location-always-missing')).toBeTruthy();
    expect(screen.getByTestId('location-precise-ok')).toBeTruthy();
    expect(screen.queryByTestId('location-fix-precise')).toBeNull();
    expect(screen.getByText(/Earnings, cash, finished deliveries, profile, help and sign out/)).toBeTruthy();
    expect(screen.queryByTestId('location-go-on-duty')).toBeNull();
    await press(screen.getByTestId('location-not-now'));
    expect(mockGoBack).toHaveBeenCalled();
    expect(Loc.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('step by step to green, then his own "Go on duty"', async () => {
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => void buttons?.[1]?.onPress?.());
    phone(['always', 'precise'], false);
    await show(<LocationSetupScreen />);
    expect(screen.getByText('Allow location')).toBeTruthy();
    expect(screen.queryByTestId('location-fix-precise')).toBeNull(); // chosen in the same prompt
    Loc.requestForegroundPermissionsAsync.mockImplementation(async () => { phone(['always']); return { status: 'granted' }; });
    await press(screen.getByTestId('location-fix-always'));
    expect(screen.getByTestId('location-precise-ok')).toBeTruthy();
    Loc.requestBackgroundPermissionsAsync.mockImplementation(async () => { phone(); return { status: 'granted' }; });
    await press(screen.getAllByTestId('location-fix-always')[0]);
    expect(useDutyStore.getState()).toMatchObject({ isOnDuty: false, location: { ready: true } });
    await press(screen.getByTestId('location-go-on-duty'));
    await waitFor(() => expect(mockGoBack).toHaveBeenCalled());
    expect(useDutyStore.getState().isOnDuty).toBe(true);
  });
});

describe('Home', () => {
  it('on duty, then location goes off: the card says why, and leads to the settings', async () => {
    await show(<HomeScreen />);
    await press(screen.getByTestId('duty-toggle'));
    expect(screen.getByText('On duty')).toBeTruthy();
    phone(['gps']);
    await act(async () => void (await useDutyStore.getState().checkLocation()));
    expect(screen.getByText('Off duty')).toBeTruthy();
    expect(screen.getByText(/Location was turned off or is no longer fully allowed/)).toBeTruthy();
    expect(screen.getByText(/Finish the order you already have as usual/)).toBeTruthy();
    await press(screen.getByTestId('duty-toggle'));
    expect(mockSetup).toHaveBeenCalled();
    phone();
    await act(async () => void (await useDutyStore.getState().checkLocation()));
    expect(screen.getByText('Go on duty')).toBeTruthy();
  });

  it('the way to the order in hand is open, the way to a new one is locked', async () => {
    phone(['always']);
    await show(<HomeScreen />);
    await press(screen.getByText('Navigate'));
    expect(mockOpenNavigation).toHaveBeenCalledTimes(1);
    act(() => useTaskStore.setState({ activeTasks: [NEW] }));
    await press(screen.getByText('Navigate'));
    expect(mockOpenNavigation).toHaveBeenCalledTimes(1);
    expect(mockSetup).toHaveBeenCalledTimes(1);
  });
});

describe('an order', () => {
  it('new: pickup and the way there are locked and lead to the location page', async () => {
    mockTaskId = 'new';
    phone(['precise']);
    await show(<TaskDetailScreen />);
    expect(screen.getByText('New order locked')).toBeTruthy();
    await press(screen.getByTestId('action-pickup'));
    await press(screen.getByText('Navigate'));
    expect(mockNavigate.mock.calls).toEqual([['LocationSetup'], ['LocationSetup']]);
    expect(mockOpenNavigation).not.toHaveBeenCalled();
    expect(markPickedUp).not.toHaveBeenCalled();
  });

  it('new, location switched off a second ago: the pickup looks again before it starts', async () => {
    mockTaskId = 'new';
    await show(<TaskDetailScreen />);
    phone(['gps']);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await press(screen.getByTestId('action-pickup'));
    expect(alert).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith('LocationSetup');
  });

  it('in hand: deliver with cash, chat, arrival, problem report and the map all stay open', async () => {
    mockTaskId = 'mine';
    phone(['gps', 'always', 'precise'], false);
    await show(<TaskDetailScreen />);
    expect(screen.queryByText('New order locked')).toBeNull();
    expect(screen.getByText(/Finish the order you already have as usual/)).toBeTruthy();
    await press(screen.getByText('Navigate'));
    expect(mockOpenNavigation).toHaveBeenCalled();
    await press(screen.getByText('Chat'));
    expect(mockNavigate).toHaveBeenCalledWith('Chat', expect.objectContaining({ orderId: 'o-mine' }));
    expect(screen.getByTestId('action-arrived').props.accessibilityState.disabled).toBe(false);
    await press(screen.getByTestId('action-deliver'));
    expect(screen.getByTestId('deliver-cash-check')).toBeTruthy();
    expect(screen.getByTestId('deliver-submit').props.accessibilityState.disabled).toBe(false);
    await press(screen.getAllByText('Report a problem')[0]);
    expect(screen.getByText('Customer not reachable')).toBeTruthy();
  });
});
