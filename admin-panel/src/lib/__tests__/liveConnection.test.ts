// The panel's live connection: never gives up, always with a fresh token.
type Handler = (arg?: unknown) => void;
const mockSocket = {
  connected: false,
  auth: undefined as unknown,
  handlers: {} as Record<string, Handler>,
  on: (ev: string, fn: Handler) => { mockSocket.handlers[ev] = fn; return mockSocket; },
  off: (ev: string) => { delete mockSocket.handlers[ev]; return mockSocket; },
  connect: jest.fn(),
  disconnect: jest.fn(),
};
const mockIo = jest.fn((..._args: unknown[]) => mockSocket);
jest.mock('socket.io-client', () => ({ io: (...args: unknown[]) => mockIo(...args) }));
jest.mock('@/lib/adminTokenRefresh', () => ({ getValidAdminAccessToken: jest.fn() }));

import { getValidAdminAccessToken } from '@/lib/adminTokenRefresh';
import { retryDelay, startLiveConnection } from '@/lib/liveConnection';

const getToken = getValidAdminAccessToken as jest.Mock;
const onChange = jest.fn();
let stop: () => void;
let serverUp: boolean;
let tokenNo: number;

const tick = (ms: number) => jest.advanceTimersByTimeAsync(ms);
/** Every attempt so far: the first through io(), the rest through connect(). */
const attempts = () => mockIo.mock.calls.length + mockSocket.connect.mock.calls.length;
const answer = () => {
  if (serverUp) {
    mockSocket.connected = true;
    mockSocket.handlers.connect?.();
  } else {
    mockSocket.handlers.connect_error?.(new Error('websocket error'));
  }
};
const drop = (reason: string) => {
  mockSocket.connected = false;
  mockSocket.handlers.disconnect?.(reason);
};
const visibility = (state: string) => {
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue(state as DocumentVisibilityState);
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  serverUp = true;
  tokenNo = 0;
  mockSocket.connected = false;
  mockSocket.handlers = {};
  mockSocket.connect.mockReset().mockImplementation(() => { setTimeout(answer, 5); });
  mockSocket.disconnect.mockReset().mockImplementation(() => {
    if (mockSocket.connected) drop('io client disconnect');
  });
  mockIo.mockReset().mockImplementation(() => { setTimeout(answer, 5); return mockSocket; });
  getToken.mockReset().mockImplementation(async () => { tokenNo += 1; return `token-${tokenNo}`; });
});
afterEach(() => {
  stop();
  jest.useRealTimers();
});

it('comes back by itself after a long outage, with a fresh token', async () => {
  stop = startLiveConnection(onChange);
  await tick(10);
  expect(onChange).toHaveBeenLastCalledWith(true);
  serverUp = false;
  drop('transport close');
  expect(onChange).toHaveBeenLastCalledWith(false);
  await tick(2 * 3600_000); // two hours without electricity at the router
  const tried = attempts();
  expect(tried).toBeGreaterThan(200); // the old code stopped after five
  expect(tried).toBeLessThan(500);
  serverUp = true;
  await tick(31_000);
  expect(onChange).toHaveBeenLastCalledWith(true);
  expect(mockSocket.auth).toEqual({ token: `token-${tokenNo}` });
  expect(tokenNo).toBe(attempts());
});

it('waits longer each time, up to 30 s, never the same for every panel', () => {
  expect(retryDelay(0, 0)).toBe(500);
  expect(retryDelay(0, 1)).toBe(1000);
  expect(retryDelay(3, 1)).toBe(8000);
  expect(retryDelay(50, 0)).toBe(15_000);
  expect(retryDelay(50, 1)).toBe(30_000);
});

it('a failed first token call is tried again (it used to leave the panel deaf)', async () => {
  getToken.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Network Error'));
  stop = startLiveConnection(onChange);
  await tick(10);
  expect(mockIo).not.toHaveBeenCalled();
  await tick(5000);
  expect(mockIo).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith(true);
});

it.each([
  ['the network returns', () => window.dispatchEvent(new Event('online'))],
  ['the window gets focus', () => window.dispatchEvent(new Event('focus'))],
  ['the tab is shown', () => visibility('visible')],
])('tries at once when %s', async (_name, event) => {
  stop = startLiveConnection(onChange);
  await tick(10);
  drop('transport close'); // the next try by itself: at least 500 ms away
  event();
  await tick(10);
  expect(onChange).toHaveBeenLastCalledWith(true);
});

it('a hidden tab does not count as someone coming back', async () => {
  stop = startLiveConnection(onChange);
  await tick(10);
  drop('transport close');
  visibility('hidden');
  await tick(10);
  expect(onChange).toHaveBeenLastCalledWith(false);
});

it('knows at once when the browser goes offline', async () => {
  stop = startLiveConnection(onChange);
  await tick(10);
  window.dispatchEvent(new Event('offline'));
  expect(mockSocket.disconnect).toHaveBeenCalled();
  expect(onChange).toHaveBeenLastCalledWith(false);
});

it('a refused token is replaced at once — but only once, then with pauses', async () => {
  mockSocket.connect.mockImplementation(() => {
    setTimeout(() => mockSocket.handlers.connect_error?.(new Error('Invalid token')), 5);
  });
  stop = startLiveConnection(onChange);
  await tick(6);
  drop('io server disconnect'); // the account was signed out everywhere
  await tick(60_000);
  const inOneMinute = attempts();
  expect(inOneMinute).toBeGreaterThan(4);
  expect(inOneMinute).toBeLessThan(12);
});

it('an attempt that never gets an answer is given up and repeated', async () => {
  mockIo.mockImplementationOnce(() => mockSocket); // silence
  stop = startLiveConnection(onChange);
  await tick(22_000);
  expect(mockSocket.connect).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenLastCalledWith(true);
});

it('signed out: no more attempts', async () => {
  serverUp = false;
  stop = startLiveConnection(onChange);
  await tick(5000);
  stop();
  const before = attempts();
  await tick(10 * 60_000);
  window.dispatchEvent(new Event('online'));
  await tick(1000);
  expect(attempts()).toBe(before);
});
