// "Hand in cash" on the Earnings screen: the real store and API client against
// a small fake office that books like the real one (one waiting hand-in, the
// same reference is the same hand-in).
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';

jest.mock('../src/services/socket.service', () => ({ __esModule: true, default: { connect: jest.fn(), disconnect: jest.fn() }, socketService: { connect: jest.fn(), disconnect: jest.fn() } }));
jest.mock('../src/lib/tokenRefresh', () => ({ refreshAccessToken: async () => null }));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ navigate: jest.fn() }),
  useFocusEffect: (run: () => void) => require('react').useEffect(() => run(), [run]),
}));

import apiService from '../src/services/api';
import EarningsScreen from '../src/screens/profile/EarningsScreen';
import { parseAmount } from '../src/screens/profile/HandInCash';
import { useAuthStore } from '../src/store/authStore';
import { useCashStore } from '../src/store/cashStore';
import { useSettingsStore } from '../src/store/settingsStore';
import { offlineQueue } from '../src/utils/offlineQueue';

type HandIn = { id: string; client_ref: string; declared: number; note: string | null; status: string };
const office = {
  mode: 'ok' as 'ok' | 'timeout' | 'lost answer',
  supported: true,
  owed: 1220.5,
  handIns: [] as HandIn[],
  history: [] as Record<string, unknown>[],
  sent: [] as Record<string, unknown>[],
};
const AT = '2026-12-25T08:00:00.000Z';

const fakeOffice: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  const url = String(config.url);
  const respond = (status: number, body: object) => {
    const response = { status, statusText: '', headers: {}, config, data: body };
    if (status >= 400) throw new AxiosError('failed', 'ERR', config, null, response);
    return response;
  };
  const noAnswer = () => new AxiosError('timeout', 'ECONNABORTED', config, null);
  if (office.mode === 'timeout') throw noAnswer();
  const waiting = office.handIns.find((h) => h.status === 'waiting');
  const answer = () => {
    if (url === '/rider/cash-hand-ins' && config.method === 'post') {
      const b = JSON.parse(String(config.data));
      office.sent.push(b);
      const same = office.handIns.find((h) => h.client_ref === b.client_ref);
      if (same) return respond(200, { success: true, data: { id: same.id, already_done: true } });
      if (waiting) return respond(409, { success: false, message: 'Your hand-in of Rs 100 is still waiting for the office.' });
      office.handIns.push({ id: `h${office.handIns.length + 1}`, client_ref: b.client_ref, declared: b.amount, note: b.note, status: 'waiting' });
      return respond(201, { success: true, data: {} });
    }
    if (url.endsWith('/cancel')) {
      if (waiting) waiting.status = 'cancelled';
      return respond(200, { success: true, data: {} });
    }
    if (url === '/rider/cash-hand-ins') {
      return respond(200, {
        success: true,
        data: {
          supported: office.supported, owed: office.owed, deliveries: 2, oldest_at: AT,
          waiting: waiting ? { id: waiting.id, hand_in_id: waiting.id, status: 'waiting', at: AT, declared: waiting.declared, rider_note: waiting.note } : null,
          history: office.history,
        },
      });
    }
    if (url === '/rider/stats') return respond(200, { success: true, data: { stats: {}, payment: { cashInHand: office.owed, unsettledEarned: 0, paymentPending: office.owed } } });
    return respond(200, { success: true, data: [] });
  };
  const response = answer();
  if (office.mode === 'lost answer') throw noAnswer();
  return response;
};

const signIn = (id: string) => useAuthStore.setState({ rider: { id, name: id, phone: '', status: 'available', totalDeliveries: 0, totalEarnings: 0 }, token: 'x', isAuthenticated: true });
const open = async () => {
  render(<EarningsScreen />);
  fireEvent.press(await screen.findByTestId('hand-in-open'));
};
const press = async (id: string) => { await act(async () => { fireEvent.press(screen.getByTestId(id)); }); };
const alertButton = (n: number) => act(async () => { (Alert.alert as jest.Mock).mock.calls.at(-1)[2][n].onPress(); });

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  apiService.getClient().defaults.adapter = fakeOffice;
  Object.assign(office, { mode: 'ok', supported: true, owed: 1220.5, handIns: [], history: [], sent: [] });
  useCashStore.setState({ riderId: null, data: null, busy: false });
  signIn('r1');
});
afterEach(async () => {
  for (const e of offlineQueue.getSnapshot()) await offlineQueue.dismiss(e.id);
  jest.restoreAllMocks();
});

it('the amount is filled in with what he owes; sent, it waits for the office; he can cancel it', async () => {
  await open();
  expect(screen.getByTestId('hand-in-amount').props.value).toBe('1220.5');
  fireEvent.changeText(screen.getByTestId('hand-in-note'), 'gave it to Ahmed');
  await press('hand-in-send');
  expect(office.sent).toEqual([{ client_ref: expect.stringMatching(/^[\w-]{8,80}$/), amount: 1220.5, note: 'gave it to Ahmed' }]);
  expect(await screen.findByTestId('hand-in-waiting')).toHaveTextContent(/You said you handed in Rs. 1,220.50/);
  expect(screen.queryByTestId('hand-in-open')).toBeNull();

  await press('hand-in-cancel');
  expect(office.handIns[0].status).toBe('waiting'); // he is asked first
  await alertButton(1);
  expect(office.handIns[0].status).toBe('cancelled');
  expect(await screen.findByTestId('hand-in-open')).toBeTruthy();
});

it('says what stays with him, and refuses nonsense and more than he owes', async () => {
  await open();
  const type = (v: string) => fireEvent.changeText(screen.getByTestId('hand-in-amount'), v);
  const off = () => screen.getByTestId('hand-in-send').props.accessibilityState.disabled;
  type('1000');
  expect(screen.getByText('Rs. 220.50 will still be with you.')).toBeTruthy();
  expect(off()).toBe(false);
  type('1220.51');
  expect(screen.getByText('You owe Rs. 1,220.50. You cannot hand in more than that.')).toBeTruthy();
  expect(off()).toBe(true);
  for (const bad of ['', '0', 'abc', '5.123', '-5']) { type(bad); expect(off()).toBe(true); }
});

it('no answer: pressed again it is the same hand-in, never two', async () => {
  await open();
  office.mode = 'timeout';
  await press('hand-in-send');
  expect(screen.getByText(/No answer from the office system/)).toBeTruthy();
  office.mode = 'lost answer'; // booked, but the phone does not hear it
  await press('hand-in-send');
  await press('hand-in-send');
  expect(new Set(office.sent.map((s) => s.client_ref)).size).toBe(1);
  office.mode = 'ok';
  await press('hand-in-send');
  expect(office.sent).toHaveLength(3);
  expect(office.handIns).toHaveLength(1);
  expect(await screen.findByTestId('hand-in-waiting')).toBeTruthy();
});

it('the answer to the send is lost but the next read shows it: no error', async () => {
  await open();
  const client = apiService.getClient();
  client.defaults.adapter = async (c) => {
    const r = await fakeOffice(c);
    if (c.method === 'post') throw new AxiosError('timeout', 'ECONNABORTED', c, null);
    return r;
  };
  await press('hand-in-send');
  expect(await screen.findByTestId('hand-in-waiting')).toBeTruthy();
  expect(screen.queryByText(/No answer/)).toBeNull();
  // the next hand-in is a new one
  office.handIns[0].status = 'received';
  await act(() => useCashStore.getState().load());
  await act(async () => { await useCashStore.getState().handIn(1220.5, ''); });
  expect(new Set(office.sent.map((s) => s.client_ref)).size).toBe(2);
});

it('a refusal from the office is shown and the screen follows the office', async () => {
  await open();
  office.handIns.push({ id: 'h9', client_ref: 'other-phone', declared: 100, note: null, status: 'waiting' });
  await press('hand-in-send');
  expect(await screen.findByTestId('hand-in-waiting')).toHaveTextContent(/Rs. 100/);
});

it('deliveries still on the phone: he must send them first', async () => {
  await offlineQueue.load();
  render(<EarningsScreen />);
  await screen.findByTestId('hand-in-open');
  await act(async () => {
    await offlineQueue.addAction('task_action', { action: 'deliver', taskId: 't1', reference: 'FB-77', cashAmount: 3000 });
  });
  expect(screen.getByText(/First send the deliveries saved on your phone \(1\)/)).toBeTruthy();
  expect(screen.getByTestId('hand-in-open').props.accessibilityState.disabled).toBe(true);
});

it('nothing owed, or an office system without hand-ins: no button', async () => {
  office.owed = 0;
  const { unmount } = render(<EarningsScreen />);
  await waitFor(() => expect(useCashStore.getState().data).not.toBeNull());
  expect(screen.queryByTestId('hand-in-open')).toBeNull();
  unmount();
  office.owed = 500; office.supported = false;
  render(<EarningsScreen />);
  await waitFor(() => expect(useCashStore.getState().data?.owed).toBe(500));
  expect(screen.queryByTestId('hand-in-open')).toBeNull();
});

it('history: both numbers, the difference in red, in Urdu too; another rider does not see it', async () => {
  office.history = [
    { id: 's1', hand_in_id: 'h1', status: 'received_with_difference', at: AT, decided_at: AT, declared: 1500, received: 900, difference: -600, still_owed: 600, received_by_name: 'Sana', office_note: 'counted twice' },
    { id: 'h2', hand_in_id: 'h2', status: 'rejected', at: AT, decided_at: AT, declared: 400, received: null, office_note: 'no cash given', received_by_name: 'Omar' },
    { id: 's3', hand_in_id: null, status: 'received', at: AT, decided_at: AT, declared: null, received: 800, difference: null },
  ];
  render(<EarningsScreen />);
  const rows = await screen.findAllByTestId('hand-over');
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent(/Received — amounts differ.*You saidRs. 1,500Office receivedRs. 900Difference− Rs. 600Still with you after thisRs. 600Counted by SanaOffice: counted twice/);
  expect(within(rows[0]).getByText('− Rs. 600')).toHaveStyle({ color: expect.any(String) });
  expect(rows[1]).toHaveTextContent(/Not accepted by the office.*Rs. 400.*no cash given/);
  expect(rows[2]).not.toHaveTextContent(/You said/);
  act(() => useSettingsStore.setState({ language: 'ur' }));
  expect(screen.getAllByTestId('hand-over')[0]).toHaveTextContent(/وصول ہوئی — رقم میں فرق ہے/);
  act(() => useSettingsStore.setState({ language: 'en' }));
  office.mode = 'timeout';
  act(() => signIn('r2'));
  expect(screen.queryAllByTestId('hand-over')).toHaveLength(0);
});

it('reads amounts the way they are typed here', () => {
  expect(parseAmount('1,250')).toBe(1250);
  expect(parseAmount('۱۲۵۰')).toBe(1250);
  expect(parseAmount('١٢٫٥')).toBe(12.5);
  expect(parseAmount(' 99.50 ')).toBe(99.5);
  for (const bad of ['', '0', '1.234', '-1', '12a']) expect(parseAmount(bad)).toBeNull();
});
