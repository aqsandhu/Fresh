// The whole way of a delivery on a weak signal: the real stores, queue and API
// client against a small fake server that books like the real one (a repeat of
// the rider's own delivery is confirmed, nothing is booked twice).
import React from 'react';
import { AppState, Alert } from 'react-native';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';

jest.mock('../src/services/socket.service', () => ({
  __esModule: true,
  default: { connect: jest.fn(), disconnect: jest.fn() },
  socketService: { connect: jest.fn(), disconnect: jest.fn(), on: jest.fn(), off: jest.fn(), subscribeToOrder: jest.fn(), unsubscribeFromOrder: jest.fn() },
}));
const mockRefresh = jest.fn(async (): Promise<string | null> => null);
jest.mock('../src/lib/tokenRefresh', () => ({ refreshAccessToken: () => mockRefresh() }));
const mockGoBack = jest.fn();
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ goBack: mockGoBack, navigate: jest.fn() }),
  useRoute: () => ({ params: { taskId: 't1' } }),
}));

import * as ImagePicker from 'expo-image-picker';
import apiService from '../src/services/api';
import { useAuthStore } from '../src/store/authStore';
import { useTaskStore, QueuedOfflineError } from '../src/store/taskStore';
import { offlineQueue } from '../src/utils/offlineQueue';
import { notificationService } from '../src/services/notification.service';
import { useOfflineSync, sendUnsent } from '../src/hooks/useOfflineSync';
import UnsentBanner from '../src/components/UnsentBanner';
import TaskCard from '../src/components/TaskCard';
import TaskDetailScreen from '../src/screens/tasks/TaskDetailScreen';
import ProfileScreen from '../src/screens/profile/ProfileScreen';

type Mode = 'ok' | 'timeout' | 'lost answer' | 'expired';
const server = {
  mode: 'ok' as Mode,
  photosFail: false,
  rider: 'r1',
  task: 'in_progress',
  cancelledByOffice: false,
  cash: 0,
  deliveries: 0,
  photos: 0,
  reports: [] as Record<string, unknown>[],
  calls: [] as string[],
};
const row = () => ({
  id: 't1', task_type: 'delivery', status: server.cancelledByOffice ? 'cancelled' : server.task, order_id: 'o1', order_number: 'FB-77',
  total_amount: '3000', paid_amount: server.cash ? '3000' : null, payment_method: 'cash_on_delivery', payment_status: server.cash ? 'completed' : 'pending', order_delivery_address: 'Street 1',
});

const fakeServer: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  const url = String(config.url);
  const call = `${config.method} ${url}`;
  server.calls.push(call);
  const respond = (status: number, body: object) => {
    const response = { status, statusText: '', headers: {}, config, data: body };
    if (status >= 400) throw new AxiosError('failed', 'ERR', config, null, response);
    return response;
  };
  const timeout = () => new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED', config, null);
  if (server.mode === 'timeout' || (server.photosFail && url.endsWith('/proof'))) throw timeout();
  if (server.mode === 'expired') return respond(401, { success: false, message: 'Token expired' });
  const mine = server.rider === useAuthStore.getState().rider?.id;
  const answer = () => {
    if (url.endsWith('/deliver')) {
      if (!mine) return respond(404, { success: false, message: 'Task not found' });
      if (server.cancelledByOffice) return respond(409, { success: false, message: 'Task is already cancelled' });
      if (server.task === 'completed') return respond(200, { success: true, data: { alreadyDone: true } });
      server.task = 'completed';
      server.cash += 3000;
      server.deliveries += 1;
      return respond(200, { success: true, data: null });
    }
    if (url.endsWith('/proof')) { server.photos += 1; return respond(200, { success: true, data: { url: 'https://cdn/p.jpg' } }); }
    if (url === '/rider/sync-issues') { server.reports.push(JSON.parse(String(config.data))); return respond(201, { success: true, data: {} }); }
    if (url === '/rider/tasks/active') return respond(200, { success: true, data: mine && !server.cancelledByOffice && server.task !== 'completed' ? [row()] : [] });
    if (url === '/rider/tasks/completed') return respond(200, { success: true, data: mine && server.task === 'completed' ? [row()] : [] });
    if (url === '/rider/tasks/t1') return respond(200, { success: true, data: { ...row(), items: [] } });
    return respond(200, { success: true, data: {} });
  };
  const response = answer();
  if (server.mode === 'lost answer') throw timeout();
  return response;
};

const store = () => useTaskStore.getState();
const signIn = (id: string) => useAuthStore.setState({ rider: { id, name: id, phone: '', status: 'available', totalDeliveries: 0, totalEarnings: 0 }, token: 'x', isAuthenticated: true });
const deliver = (proof?: string) => store().markDelivered('t1', undefined, proof);
const settle = () => offlineQueue.idle();

beforeEach(async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  apiService.getClient().defaults.adapter = fakeServer;
  Object.assign(server, { mode: 'ok', photosFail: false, rider: 'r1', task: 'in_progress', cancelledByOffice: false, cash: 0, deliveries: 0, photos: 0, reports: [], calls: [] });
  mockRefresh.mockResolvedValue(null);
  mockGoBack.mockClear();
  signIn('r1');
  store().reset();
  await store().fetchActiveTasks();
});
afterEach(async () => {
  server.mode = 'ok';
  server.photosFail = false;
  signIn('r1');
  await offlineQueue.processQueue(true);
  await settle();
  for (const e of offlineQueue.getSnapshot()) await offlineQueue.dismiss(e.id);
  jest.restoreAllMocks();
});

describe('a delivery is recorded once, whatever the signal does', () => {
  it('timeout while the phone still says "connected": kept with its cash, sent later', async () => {
    server.mode = 'timeout';
    await expect(deliver()).rejects.toBeInstanceOf(QueuedOfflineError);
    expect(offlineQueue.getSnapshot()[0].payload).toMatchObject({ cashAmount: 3000, reference: 'FB-77' });
    server.mode = 'ok';
    await sendUnsent(true);
    expect(server).toMatchObject({ cash: 3000, deliveries: 1 });
    expect(offlineQueue.getSnapshot()).toEqual([]);
    expect(store().completedTasks.map((t) => t.id)).toEqual(['t1']);
  });

  it('the server booked it but its answer was lost: the repeat books nothing again', async () => {
    server.mode = 'lost answer';
    await expect(deliver()).rejects.toBeInstanceOf(QueuedOfflineError);
    await sendUnsent(true); // the second answer is lost too
    expect(offlineQueue.getSnapshot()).toHaveLength(1);
    server.mode = 'ok';
    await Promise.all([sendUnsent(true), sendUnsent(true), offlineQueue.processQueue(true)]);
    expect(server).toMatchObject({ cash: 3000, deliveries: 1, reports: [] });
    expect(offlineQueue.getSnapshot()).toEqual([]);
  });

  it('sign-in expired and its renewal fails on the bad network: kept, not dropped as a 401', async () => {
    server.mode = 'expired';
    await expect(deliver()).rejects.toBeInstanceOf(QueuedOfflineError);
    expect(mockRefresh).toHaveBeenCalled();
    expect(offlineQueue.getSnapshot()).toHaveLength(1);
    server.mode = 'ok';
    await sendUnsent(true);
    expect(server.deliveries).toBe(1);
  });

  it('the session ends, another rider uses the phone, the first one comes back', async () => {
    server.mode = 'timeout';
    await deliver().catch(() => undefined);
    useAuthStore.getState().endSession('Your session has ended');
    expect(store().completedTasks).toEqual([]);
    server.mode = 'ok';
    await sendUnsent(true);
    signIn('r2');
    await sendUnsent(true);
    await store().refreshAll();
    expect(offlineQueue.getSnapshot()).toEqual([]);
    expect(store().completedTasks).toEqual([]);
    expect(server).toMatchObject({ deliveries: 0, reports: [] });
    signIn('r1');
    await sendUnsent(true);
    expect(server).toMatchObject({ cash: 3000, deliveries: 1 });
  });

  it('the session ends while the delivery is on its way: kept, and not left in the next rider\'s list', async () => {
    server.mode = 'expired';
    mockRefresh.mockImplementation(async () => {
      useAuthStore.getState().endSession('Your session has ended');
      return null;
    });
    await expect(deliver()).rejects.toBeInstanceOf(QueuedOfflineError);
    expect(store().activeTasks).toEqual([]);
    expect(store().completedTasks).toEqual([]);
    server.mode = 'ok';
    signIn('r1');
    await sendUnsent(true);
    expect(server.deliveries).toBe(1);
  });

  it('the photo cannot be uploaded: the delivery counts at once, the photo follows', async () => {
    server.photosFail = true;
    await deliver('file:///cam.jpg');
    await settle();
    expect(server).toMatchObject({ deliveries: 1, photos: 0 });
    expect(offlineQueue.getSnapshot().map((e) => e.payload.action)).toEqual(['proof']);
    server.photosFail = false;
    await sendUnsent(true);
    await settle();
    expect(server).toMatchObject({ deliveries: 1, photos: 1 });
    expect(offlineQueue.getSnapshot()).toEqual([]);
  });

  it('cancelled by the office meanwhile: rider and office both learn it', async () => {
    const notify = jest.spyOn(notificationService, 'notifyInfo').mockResolvedValue(undefined);
    server.mode = 'timeout';
    await deliver().catch(() => undefined);
    server.mode = 'ok';
    server.cancelledByOffice = true;
    await sendUnsent(true);
    expect(notify).toHaveBeenCalledWith('Not recorded: Delivery #FB-77', 'The system did not accept it. Reason: Task is already cancelled');
    expect(server.reports).toEqual([expect.objectContaining({ action: 'deliver', task_id: 't1', reference: 'FB-77', reason: 'Task is already cancelled', cash_amount: 3000 })]);
    expect(offlineQueue.getSnapshot()[0].state).toBe('attention');
    expect(store().completedTasks).toEqual([]);
  });
});

describe('when it is sent', () => {
  const delivers = () => server.calls.filter((c) => c.endsWith('/deliver')).length;
  const listeners: ((s: string) => void)[] = [];
  beforeEach(async () => {
    listeners.length = 0;
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, cb: (s: string) => void) => {
      listeners.push(cb);
      return { remove: jest.fn() };
    }) as never);
    server.mode = 'timeout';
    await deliver().catch(() => undefined);
    server.calls = [];
  });

  it('on start / sign-in', async () => {
    renderHook(() => useOfflineSync(false));
    await waitFor(() => expect(delivers()).toBe(1));
  });

  it('when the app comes to the front and when the connection returns', async () => {
    const { rerender } = renderHook(({ off }: { off: boolean }) => useOfflineSync(off), { initialProps: { off: true } });
    await waitFor(() => expect(delivers()).toBe(1));
    await act(async () => { await sendUnsent(false); });
    act(() => listeners[0]('background'));
    act(() => listeners[0]('active'));
    await waitFor(() => expect(delivers()).toBe(2));
    await act(async () => { await sendUnsent(false); });
    rerender({ off: false });
    await waitFor(() => expect(delivers()).toBe(3));
  });

  it('every 30 seconds while something waits, although the phone never says "offline"', async () => {
    jest.useFakeTimers();
    try {
      const { unmount } = renderHook(() => useOfflineSync(false));
      await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
      expect(delivers()).toBe(1);
      server.mode = 'ok';
      await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
      expect(server.deliveries).toBe(1);
      const after = server.calls.length;
      await act(async () => { await jest.advanceTimersByTimeAsync(120_000); });
      expect(server.calls.length).toBe(after); // nothing waits → no traffic
      unmount();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('what the rider sees', () => {
  it('waiting: how many, which, the cash, and "Send now"', async () => {
    server.mode = 'timeout';
    await deliver().catch(() => undefined);
    render(<UnsentBanner />);
    expect(screen.getByText('Saved on your phone, not sent yet: 1')).toBeTruthy();
    expect(screen.getByText(/Delivery · #FB-77/)).toBeTruthy();
    expect(screen.getByText('Cash in it, not yet in the office records: Rs. 3,000')).toBeTruthy();
    server.mode = 'ok';
    fireEvent.press(screen.getByTestId('unsent-send'));
    await waitFor(() => expect(screen.queryByTestId('unsent-waiting')).toBeNull());
    expect(server.deliveries).toBe(1);
  });

  it('the task card carries a mark while its delivery waits', async () => {
    server.mode = 'timeout';
    await deliver().catch(() => undefined);
    render(<TaskCard task={store().completedTasks[0]} />);
    expect(screen.getByTestId('unsent-chip')).toBeTruthy();
    server.mode = 'ok';
    await act(async () => { await sendUnsent(true); });
    expect(screen.queryByTestId('unsent-chip')).toBeNull();
  });

  it('refused: the reason, the cash, "Try again", and "Remove" only after a second yes', async () => {
    server.mode = 'timeout';
    await deliver().catch(() => undefined);
    server.mode = 'ok';
    server.cancelledByOffice = true;
    await sendUnsent(true);
    render(<UnsentBanner taskId="t1" />);
    expect(screen.getByText('The system did not accept it. Reason: Task is already cancelled')).toBeTruthy();
    expect(screen.getByText('You collected Rs. 3,000 for it. Settle it with the office.')).toBeTruthy();
    expect(screen.getByText(/The office has been told\./)).toBeTruthy();
    const before = server.calls.length;
    fireEvent.press(screen.getByTestId('unsent-retry'));
    await waitFor(() => expect(server.calls.slice(before).some((c) => c.endsWith('/deliver'))).toBe(true));
    await waitFor(() => expect(screen.getByTestId('unsent-remove')).toBeEnabled());
    expect(server.reports).toHaveLength(1);
    fireEvent.press(screen.getByTestId('unsent-remove'));
    expect(screen.getByTestId('unsent-refused')).toBeTruthy(); // nothing happens before the yes
    const buttons = (Alert.alert as jest.Mock).mock.calls[0][2] as { style?: string; onPress?: () => void }[];
    await act(async () => { buttons.find((b) => b.style === 'destructive')?.onPress?.(); });
    await waitFor(() => expect(screen.queryByTestId('unsent-refused')).toBeNull());
  });

  it('the Delivered button: two quick taps are one delivery', async () => {
    (ImagePicker.launchCameraAsync as jest.Mock).mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///cam.jpg' }] });
    render(<TaskDetailScreen />);
    await waitFor(() => expect(screen.getByTestId('action-deliver')).toBeEnabled());
    fireEvent.press(screen.getByTestId('action-deliver'));
    fireEvent.press(screen.getByTestId('deliver-cash-check'));
    await act(async () => { fireEvent.press(screen.getByTestId('deliver-proof')); });
    await waitFor(() => expect(ImagePicker.launchCameraAsync).toHaveBeenCalled());
    server.calls = [];
    const submit = screen.getByTestId('deliver-submit');
    act(() => {
      fireEvent.press(submit);
      fireEvent.press(submit);
    });
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Delivered', 'Delivery confirmed. Great work!', expect.anything()));
    expect(server.calls.filter((c) => c.endsWith('/deliver'))).toHaveLength(1);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    await act(async () => { await settle(); });
    expect(server.photos).toBe(1);
  });

  it('signing out with unsent entries warns that they wait for him on this phone', async () => {
    render(<ProfileScreen />);
    fireEvent.press(screen.getByText('Sign out'));
    expect((Alert.alert as jest.Mock).mock.calls[0][1]).toBe('You will go off duty and stop receiving tasks.');
    server.mode = 'timeout';
    await act(async () => { await deliver().catch(() => undefined); });
    fireEvent.press(screen.getByText('Sign out'));
    expect((Alert.alert as jest.Mock).mock.calls[1][1]).toMatch(/^1 entry\(ies\) are saved on this phone and not sent yet/);
  });

  it('a problem reported without signal is kept too', async () => {
    server.mode = 'timeout';
    render(<TaskDetailScreen />);
    await waitFor(() => expect(screen.getByText('Report a problem')).toBeTruthy());
    fireEvent.press(screen.getByText('Report a problem'));
    fireEvent.press(await screen.findByText('Customer not reachable'));
    fireEvent.press(screen.getByTestId('problem-submit'));
    const confirm = (Alert.alert as jest.Mock).mock.calls[0][2] as { style?: string; onPress?: () => void }[];
    await act(async () => { confirm.find((b) => b.style === 'destructive')?.onPress?.(); });
    await waitFor(() => expect(offlineQueue.getSnapshot().map((e) => e.payload.reason)).toEqual(['Customer not reachable']));
    expect(store().activeTasks).toEqual([]);
  });
});
