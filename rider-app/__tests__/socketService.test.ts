// Rider realtime: one socket per signed-in rider, rooms re-joined after a
// reconnect, and every server event does what the rider expects (new task,
// cancelled task, blocked account, duty switched off, chat toasts).
type Handler = (data?: any) => void;
type FakeSocket = {
  handlers: Record<string, Handler>;
  managerHandlers: Record<string, Handler>;
  emit: jest.Mock;
  on: jest.Mock;
  off: jest.Mock;
  removeAllListeners: jest.Mock;
  connect: jest.Mock;
  disconnect: jest.Mock;
  connected: boolean;
  active: boolean;
  auth: unknown;
  io: { on: jest.Mock };
};
const mockSockets: FakeSocket[] = [];
const mockIo = jest.fn((_url: string, opts: Record<string, unknown>) => {
  const s: FakeSocket = {
    handlers: {}, managerHandlers: {}, emit: jest.fn(), off: jest.fn(), removeAllListeners: jest.fn(), connect: jest.fn(), disconnect: jest.fn(),
    connected: true, active: true, auth: opts.auth,
    on: jest.fn((event: string, cb: Handler) => { s.handlers[event] = cb; }),
    io: { on: jest.fn((event: string, cb: Handler) => { s.managerHandlers[event] = cb; }) },
  };
  mockSockets.push(s);
  return s;
});
jest.mock('socket.io-client', () => ({ io: (url: string, opts: Record<string, unknown>) => mockIo(url, opts) }));

const mockAuth = { token: 'tok-1' as string | null, endSession: jest.fn() };
jest.mock('../src/store/authStore', () => ({ useAuthStore: { getState: () => mockAuth } }));
const mockTasks = {
  fetchActiveTasks: jest.fn(async () => undefined), fetchCompletedTasks: jest.fn(async () => undefined),
  fetchMyStats: jest.fn(async () => undefined), removeTask: jest.fn(),
};
jest.mock('../src/store/taskStore', () => ({ useTaskStore: { getState: () => mockTasks } }));
const mockCash = { load: jest.fn(async () => undefined) };
jest.mock('../src/store/cashStore', () => ({ useCashStore: { getState: () => mockCash } }));
const mockNotify = {
  notifyNewTask: jest.fn(async () => undefined), notifyTaskCancelled: jest.fn(async () => undefined),
  notifyTaskUpdated: jest.fn(async () => undefined), notifyInfo: jest.fn(async () => undefined), notifyChat: jest.fn(async () => undefined),
};
jest.mock('../src/services/notification.service', () => ({ get notificationService() { return mockNotify; } }));
const mockDuty = { endedByOffice: jest.fn(async () => undefined), followServer: jest.fn(async () => undefined) };
jest.mock('../src/store/dutyStore', () => ({ useDutyStore: { getState: () => mockDuty } }));

/** The token the socket would send right now. */
const tokenSent = () => {
  const send = jest.fn();
  (mockIo.mock.calls[0][1].auth as (cb: typeof send) => void)(send);
  return send.mock.calls[0][0].token;
};

import socketService, { setActiveChatOrder } from '../src/services/socket.service';
import { useSettingsStore } from '../src/store/settingsStore';

const mockRefresh = jest.fn(async (): Promise<string | null> => null);
jest.mock('../src/lib/tokenRefresh', () => ({ refreshAccessToken: () => mockRefresh() }));

const last = () => mockSockets[mockSockets.length - 1];

beforeEach(() => {
  socketService.disconnect();
  mockSockets.length = 0;
  jest.clearAllMocks();
  mockAuth.token = 'tok-1';
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('connection', () => {
  it('no token, no socket', () => {
    mockAuth.token = null;
    socketService.connect();
    expect(mockIo).not.toHaveBeenCalled();
  });

  it('connects over websocket once; every attempt asks for the token of that moment', () => {
    socketService.connect();
    socketService.connect();
    expect(mockIo).toHaveBeenCalledTimes(1);
    expect(mockIo.mock.calls[0][1]).toMatchObject({ transports: ['websocket'], reconnectionAttempts: Infinity });
    expect(tokenSent()).toBe('tok-1');
    // Refreshed after 15 minutes: same socket, new token at the next attempt.
    mockAuth.token = 'tok-2';
    socketService.tokenRefreshed();
    expect(mockIo).toHaveBeenCalledTimes(1);
    expect(tokenSent()).toBe('tok-2');
    expect(socketService.isConnected()).toBe(true);
  });

  it('after a reconnect: rooms joined again, tasks re-synced, duty compared with the office', () => {
    socketService.connect();
    socketService.subscribeToOrder('o1');
    last().emit.mockClear();
    last().handlers.connect();
    expect(last().emit).toHaveBeenCalledWith('order:subscribe', 'o1');
    expect(mockTasks.fetchActiveTasks).toHaveBeenCalled();
    expect(mockDuty.followServer).toHaveBeenCalled();
  });

  describe('the sign-in token ran out while the connection was down', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const down = (active: boolean) => Object.assign(last(), { connected: false, active });

    it('refused by the server: a fresh token is fetched and the same socket connects again, less often each time', async () => {
      socketService.connect();
      down(false);
      mockRefresh.mockImplementation(async () => (mockAuth.token = 'tok-new'));
      last().handlers.connect_error(new Error('Invalid token'));
      last().handlers.connect_error(new Error('Invalid token'));
      await jest.advanceTimersByTimeAsync(1000);
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      expect(last().connect).toHaveBeenCalledTimes(1);
      expect(tokenSent()).toBe('tok-new');
      expect(mockIo).toHaveBeenCalledTimes(1);
      last().handlers.connect_error(new Error('Invalid token'));
      await jest.advanceTimersByTimeAsync(1000);
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1000);
      expect(mockRefresh).toHaveBeenCalledTimes(2);
    });

    it('no signal: socket.io goes on trying by itself, nothing is refreshed', async () => {
      socketService.connect();
      down(true);
      last().handlers.connect_error(new Error('websocket error'));
      last().handlers.disconnect('transport close');
      await jest.advanceTimersByTimeAsync(60_000);
      expect(mockRefresh).not.toHaveBeenCalled();
      expect(last().connect).not.toHaveBeenCalled();
    });

    it('the server hung up: connected again; the app has a new token: at once', async () => {
      socketService.connect();
      down(false);
      last().handlers.disconnect('io server disconnect');
      await jest.advanceTimersByTimeAsync(1000);
      expect(last().connect).toHaveBeenCalledTimes(1);
      socketService.tokenRefreshed();
      expect(last().connect).toHaveBeenCalledTimes(2);
    });

    it('signed out meanwhile: stays down', async () => {
      socketService.connect();
      down(false);
      last().handlers.connect_error(new Error('Invalid token'));
      socketService.disconnect();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(mockRefresh).not.toHaveBeenCalled();
      expect(mockIo).toHaveBeenCalledTimes(1);
    });
  });
});

describe('server events', () => {
  beforeEach(() => socketService.connect());

  it('new assignment: reload tasks and notify', () => {
    last().handlers['rider:new_assignment']({ orderId: 'o1', orderNumber: 'ORD-1', taskId: 't1' });
    expect(mockTasks.fetchActiveTasks).toHaveBeenCalled();
    expect(mockNotify.notifyNewTask).toHaveBeenCalledWith({ orderId: 'o1', orderNumber: 'ORD-1', taskId: 't1' });
  });

  it('cancelled task: removed at once and the rider told', () => {
    last().handlers['rider:task_cancelled']({ taskId: 't1', orderNumber: 'ORD-1' });
    expect(mockTasks.removeTask).toHaveBeenCalledWith('t1');
    expect(mockNotify.notifyTaskCancelled).toHaveBeenCalled();
  });

  it('task changed by the office: re-sync, and tell the rider only when there is a message', () => {
    last().handlers['rider:task_updated']({ taskId: 't1', status: 'completed' });
    expect(mockTasks.fetchCompletedTasks).toHaveBeenCalled();
    expect(mockNotify.notifyTaskUpdated).not.toHaveBeenCalled();
    last().handlers['rider:task_updated']({ taskId: 't1', message: 'New cash amount: Rs 950' });
    expect(mockNotify.notifyTaskUpdated).toHaveBeenCalledWith(expect.objectContaining({ message: 'New cash amount: Rs 950' }));
  });

  it('blocked account: signed out with the reason', () => {
    last().handlers['rider:account_blocked']({ message: 'Blocked by admin' });
    expect(mockAuth.endSession).toHaveBeenCalledWith('Blocked by admin');
  });

  it('office switched duty off: duty ends on the phone too', () => {
    last().handlers['rider:status_changed']({ status: 'offline' });
    expect(mockDuty.endedByOffice).toHaveBeenCalledTimes(1);
    last().handlers['rider:status_changed']({ status: 'available' });
    expect(mockDuty.endedByOffice).toHaveBeenCalledTimes(1);
  });

  it('cash counted: stats refreshed and rider told', () => {
    last().handlers['rider:cash_received']({ message: 'Rs 5,000 received' });
    expect(mockTasks.fetchMyStats).toHaveBeenCalled();
    expect(mockCash.load).toHaveBeenCalled();
    expect(mockNotify.notifyInfo).toHaveBeenCalledWith(expect.any(String), 'Rs 5,000 received'); // an older server
    last().handlers['rider:cash_received']({ amount: 1500, declared: 1500, difference: 0, stillOwed: 0, message: 'x' });
    expect(mockNotify.notifyInfo).toHaveBeenLastCalledWith('Cash received by office', 'The office received Rs. 1,500 from you.');
  });

  it('cash counted with a difference: all three numbers, in his language', () => {
    last().handlers['rider:cash_received']({ amount: 900, declared: 1500, difference: -600, stillOwed: 600, message: 'x' });
    expect(mockNotify.notifyInfo).toHaveBeenLastCalledWith('Cash: the amounts differ', 'You said Rs. 1,500. The office received Rs. 900. Difference: Rs. 600. Still with you: Rs. 600.');
    useSettingsStore.setState({ language: 'ur' });
    last().handlers['rider:cash_received']({ amount: 900, declared: 1500, difference: -600, stillOwed: 600 });
    expect(mockNotify.notifyInfo).toHaveBeenLastCalledWith('رقم میں فرق ہے', expect.stringContaining('آپ نے Rs. 1,500 بتائے۔ آفس کو Rs. 900 ملے۔ فرق: Rs. 600۔'));
    useSettingsStore.setState({ language: 'en' });
    last().handlers['rider:cash_rejected']({ declared: 400, reason: 'no cash given' });
    expect(mockNotify.notifyInfo).toHaveBeenLastCalledWith('Cash not accepted', 'The office did not accept your hand-in of Rs. 400. Reason: no cash given');
    expect(mockCash.load).toHaveBeenCalledTimes(3);
  });

  it('a followed order closed by the office: re-sync', () => {
    last().handlers['order:update']({ orderId: 'o1', status: 'preparing' });
    expect(mockTasks.fetchActiveTasks).not.toHaveBeenCalled();
    last().handlers['order:update']({ orderId: 'o1', status: 'cancelled' });
    expect(mockTasks.fetchActiveTasks).toHaveBeenCalled();
  });

  it('chat toasts: not for my own messages, not for the chat I have open', () => {
    last().handlers['chat:notification']({ orderId: 'o1', senderType: 'rider', message: 'mine' });
    setActiveChatOrder('o2');
    last().handlers['chat:notification']({ orderId: 'o2', senderType: 'customer', message: 'open chat' });
    expect(mockNotify.notifyChat).not.toHaveBeenCalled();
    last().handlers['chat:notification']({ orderId: 'o3', senderType: 'customer', senderName: 'Sara', message: 'Gate 2' });
    expect(mockNotify.notifyChat).toHaveBeenCalledWith({ orderId: 'o3', senderName: 'Sara', message: 'Gate 2' });
    setActiveChatOrder(null);
  });
});

describe('sending', () => {
  it('rooms, chat, typing, location and generic listeners', () => {
    socketService.connect();
    const s = last();
    socketService.subscribeToOrder('o9');
    socketService.unsubscribeFromOrder('o9');
    socketService.sendChatMessage('o9', 'on my way');
    socketService.emitTyping('o9', true);
    expect(socketService.emitLocation('r1', 32.1, 74.2)).toBe(true);
    expect(s.emit.mock.calls).toEqual([
      ['order:subscribe', 'o9'],
      ['order:unsubscribe', 'o9'],
      ['chat:send', { orderId: 'o9', message: 'on my way' }],
      ['chat:typing', { orderId: 'o9', isTyping: true }],
      ['rider:location', { riderId: 'r1', latitude: 32.1, longitude: 74.2, accuracy: null }],
    ]);
    s.connected = false;
    expect(socketService.emitLocation('r1', 32.1, 74.2)).toBe(false); // an old position must not go out later
    s.connected = true;
    const cb = jest.fn();
    socketService.on('x', cb);
    socketService.off('x', cb);
    socketService.off('x');
    expect(s.off).toHaveBeenCalledTimes(2);
    expect(socketService.getSocket()).toBe(s);
    socketService.disconnect();
    expect(s.removeAllListeners).toHaveBeenCalled();
    expect(socketService.getSocket()).toBeNull();
    expect(socketService.isConnected()).toBe(false);
  });
});
