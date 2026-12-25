// The bars at the bottom of every page: new orders, not connected, sound off
// or blocked — and who gets them.
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { NewOrderAlarm } from '@/components/notifications/NewOrderAlarm';
import { useOpenOrderRequest } from '@/lib/openOrderRequest';
import { ROUTER_FUTURE } from '@/lib/routerFuture';

const mockAuth: { isAuthenticated: boolean; user: unknown } = { isAuthenticated: true, user: null };
jest.mock('@/context/AuthContext', () => ({ useAuthContext: () => mockAuth }));
const mockCity = { selectedCityId: 'gujrat' };
jest.mock('@/context/CityContext', () => ({ useCityContext: () => mockCity }));
const mockLive = { isSocketConnected: true };
jest.mock('@/context/NotificationContext', () => ({ useNotifications: () => mockLive }));
const mockEvents: Record<string, ((d?: unknown) => void) | undefined> = {};
jest.mock('@/services/socket', () => ({
  onNewOrder: (fn: () => void) => { mockEvents['order:new'] = fn; },
  onOrderStatusUpdated: (fn: () => void) => { mockEvents['order:status_updated'] = fn; },
  onOrderCancelled: (fn: () => void) => { mockEvents['order:cancelled'] = fn; },
  offSocketEvent: (ev: string) => { delete mockEvents[ev]; },
}));
jest.mock('@/services/pendingOrders.service', () => ({ fetchPendingOrders: jest.fn(), pingServer: jest.fn() }));
let mockSound = { enabled: true, volume: 1, status: 'ready' };
const mockSoundListeners = new Set<() => void>();
jest.mock('@/lib/alarmSound', () => ({
  getSoundState: () => mockSound,
  subscribeSound: (fn: () => void) => { mockSoundListeners.add(fn); return () => mockSoundListeners.delete(fn); },
  startAlarmSound: jest.fn(() => () => undefined),
  ringAlarm: jest.fn(async () => true),
  testSound: jest.fn(async () => true),
  setSoundEnabled: jest.fn(),
}));

const { fetchPendingOrders, pingServer } = require('@/services/pendingOrders.service');
const sound = require('@/lib/alarmSound');

let store: Record<string, string>;
let pending: Array<{ id: string; orderNumber: string; placedAt: string; isUrgent?: boolean }>;
let n = 0;
const order = (over = {}) => {
  n += 1;
  return { id: `o${n}`, orderNumber: `ORD-${n}`, placedAt: new Date(Date.now() - 60_000 + n).toISOString(), ...over };
};
const opened = jest.fn();
const Page = () => {
  useOpenOrderRequest(opened);
  return <p data-testid="path">{useLocation().pathname}</p>;
};
const tree = () => <MemoryRouter future={ROUTER_FUTURE} initialEntries={['/admin/products']}><Page /><NewOrderAlarm /></MemoryRouter>;
const tick = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const open = async () => {
  const view = render(tree());
  await tick(0);
  return view;
};

class FakeNotification {
  static permission = 'default';
  static shown: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  close = jest.fn();
  constructor(public title: string, public options: { body: string; tag: string }) { FakeNotification.shown.push(this); }
}

beforeEach(() => {
  jest.useFakeTimers();
  store = {};
  (localStorage.getItem as jest.Mock).mockImplementation((k: string) => store[k] ?? null);
  (localStorage.setItem as jest.Mock).mockImplementation((k: string, v: string) => { store[k] = v; });
  mockAuth.isAuthenticated = true;
  mockAuth.user = { id: 'u1', role: 'admin', permissions: ['orders.view'] };
  mockCity.selectedCityId = 'gujrat';
  mockLive.isSocketConnected = true;
  mockSound = { enabled: true, volume: 1, status: 'ready' };
  sound.startAlarmSound.mockImplementation(() => () => undefined);
  sound.ringAlarm.mockImplementation(async () => true);
  sound.testSound.mockImplementation(async () => true);
  pending = [];
  fetchPendingOrders.mockImplementation(async () => ({ orders: [...pending], total: pending.length }));
  pingServer.mockImplementation(async () => ({ orders: [], total: 0 }));
  FakeNotification.permission = 'default';
  FakeNotification.shown = [];
  (global as unknown as { Notification: unknown }).Notification = FakeNotification;
  document.title = 'Fresh Bazar Admin';
});
afterEach(() => jest.useRealTimers());

beforeEach(() => {
  // setupTests' mock loses its implementation to restoreMocks.
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as never;
});

it('nothing to report: no bar', async () => {
  await open();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
  expect(document.title).toBe('Fresh Bazar Admin');
});

it('a new order: rings, in English and Urdu, with the count in the tab title', async () => {
  await open();
  const o = order();
  pending = [o];
  act(() => mockEvents['order:new']!({ orderId: o.id, orderNumber: o.orderNumber }));
  await tick(0);
  expect(screen.getByRole('alert')).toHaveTextContent(`New order نیا آرڈر آیا ہے#${o.orderNumber}`);
  expect(document.title).toBe('(1) New order! Fresh Bazar Admin');
  expect(sound.ringAlarm).toHaveBeenCalledTimes(1);
  await tick(15_000);
  expect(sound.ringAlarm).toHaveBeenCalledTimes(4);
  expect(useQueryClient().invalidateQueries).toHaveBeenCalledWith({ queryKey: ['orders'] });
});

it('"I\'ve seen it" stops the sound for the orders on the bar', async () => {
  pending = [order(), order()];
  await open();
  expect(screen.getByRole('alert')).toHaveTextContent('2 new orders');
  fireEvent.click(screen.getByRole('button', { name: /I've seen it/ }));
  expect(screen.queryByRole('alert')).toBeNull();
  sound.ringAlarm.mockClear();
  await tick(60_000);
  expect(sound.ringAlarm).not.toHaveBeenCalled();
  expect(document.title).toBe('(2) Fresh Bazar Admin'); // still to be confirmed
});

it('"Open order" opens the oldest one on the Orders page', async () => {
  const [a, b] = [order(), order()];
  pending = [b, a];
  await open();
  fireEvent.click(screen.getByRole('button', { name: /Open order/ }));
  expect(opened).toHaveBeenCalledWith(a.id);
  expect(screen.getByTestId('path')).toHaveTextContent('/admin/orders');
});

it('handled by someone else: the status event takes the bar away', async () => {
  pending = [order()];
  await open();
  expect(screen.getByRole('alert')).toBeInTheDocument();
  pending = [];
  act(() => mockEvents['order:status_updated']!({}));
  await tick(0);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('many orders: the first numbers and how many more', async () => {
  pending = Array.from({ length: 7 }, (_, i) => order({ isUrgent: i === 0 }));
  await open();
  expect(screen.getByRole('alert')).toHaveTextContent(`⚡#${pending[0].orderNumber}, #${pending[1].orderNumber}`);
  expect(screen.getByRole('alert')).toHaveTextContent('+2');
});

describe('connection', () => {
  it('live connection AND the regular check down → red bar; back → gone, and missed orders ring', async () => {
    const view = await open();
    mockLive.isSocketConnected = false;
    view.rerender(tree());
    await tick(30_000);
    expect(screen.queryByRole('alert')).toBeNull(); // the check still works: orders still ring
    mockLive.isSocketConnected = true;
    view.rerender(tree());
    fetchPendingOrders.mockRejectedValue(new Error('Network Error'));
    mockLive.isSocketConnected = false;
    view.rerender(tree());
    await tick(0); // the connection broke off: the server is asked at once
    expect(screen.getByRole('alert')).toHaveTextContent('Not connected, trying again');
    expect(document.documentElement.style.getPropertyValue('--order-bars')).not.toBe('');
    pending = [order()];
    fetchPendingOrders.mockImplementation(async () => ({ orders: [...pending], total: 1 }));
    mockLive.isSocketConnected = true;
    view.rerender(tree());
    await tick(0); // at once, not at the next regular check
    expect(screen.getByRole('alert')).toHaveTextContent('New order');
    expect(sound.ringAlarm).toHaveBeenCalled();
  });

  it('the browser reports no network → the red bar at once', async () => {
    await open();
    fetchPendingOrders.mockRejectedValue(new Error('Network Error'));
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByRole('alert')).toHaveTextContent('Not connected');
    fetchPendingOrders.mockResolvedValue({ orders: [], total: 0 });
    act(() => { window.dispatchEvent(new Event('online')); });
    await tick(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('sound', () => {
  it('blocked by the browser → a bar with "Turn on sound" and "Test"', async () => {
    mockSound = { ...mockSound, status: 'blocked' };
    await open();
    expect(screen.getByRole('status')).toHaveTextContent('The browser is blocking the order sound.');
    fireEvent.click(screen.getByRole('button', { name: /Test/ }));
    expect(sound.setSoundEnabled).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Turn on sound/ }));
    expect(sound.setSoundEnabled).toHaveBeenCalledWith(true);
    expect(sound.testSound).toHaveBeenCalledTimes(2);
    act(() => { mockSound = { ...mockSound, status: 'ready' }; mockSoundListeners.forEach((fn) => fn()); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('switched off → a warning that stays', async () => {
    mockSound = { ...mockSound, enabled: false };
    await open();
    await tick(60_000);
    expect(screen.getByRole('status')).toHaveTextContent('Order sound is OFF on this computer.');
  });
});

describe('who gets it', () => {
  it('a role without orders.view: no order check, no order events, no sound bar', async () => {
    mockAuth.user = { id: 'u2', role: 'admin', permissions: ['products.view'] };
    mockSound = { ...mockSound, status: 'blocked' };
    pending = [order()];
    await open();
    await tick(60_000);
    expect(fetchPendingOrders).not.toHaveBeenCalled();
    expect(mockEvents['order:new']).toBeUndefined();
    expect(sound.ringAlarm).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
    // … but it does hear that the connection is gone.
    pingServer.mockRejectedValue(new Error('Network Error'));
    await tick(60_000);
    expect(screen.getByRole('alert')).toHaveTextContent('Not connected');
  });

  it('nobody signed in: nothing runs', async () => {
    mockAuth.isAuthenticated = false;
    mockAuth.user = null;
    await open();
    expect(fetchPendingOrders).not.toHaveBeenCalled();
    expect(sound.startAlarmSound).not.toHaveBeenCalled();
  });

  it('another city chosen → its orders, not those of the city before', async () => {
    pending = [order()];
    const view = await open();
    pending = [];
    mockCity.selectedCityId = 'lahore';
    view.rerender(tree());
    await tick(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('pop-ups of the computer', () => {
  it('only after they were allowed, only while the panel is not in front', async () => {
    jest.spyOn(document, 'hasFocus').mockReturnValue(false);
    pending = [order()];
    await open();
    expect(FakeNotification.shown).toHaveLength(0); // never asked, never shown
    FakeNotification.permission = 'granted';
    const o = order();
    pending = [...pending, o];
    act(() => mockEvents['order:new']!({ orderId: o.id, orderNumber: o.orderNumber }));
    await tick(0);
    expect(FakeNotification.shown[0]).toMatchObject({ title: `New order #${o.orderNumber}`, options: { tag: `order-${o.id}` } });
    jest.spyOn(window, 'focus').mockImplementation(() => undefined);
    act(() => FakeNotification.shown[0].onclick!());
    expect(opened).toHaveBeenCalledWith(o.id);
    pending = [...pending, order(), order()];
    await tick(25_000);
    expect(FakeNotification.shown[1].title).toBe('2 new orders');
    jest.spyOn(document, 'hasFocus').mockReturnValue(true);
    pending = [...pending, order()];
    await tick(25_000);
    expect(FakeNotification.shown).toHaveLength(2);
  });
});
