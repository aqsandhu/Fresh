// W16 (round 10): live admin alerts — each socket event becomes a stored
// notification with the right text / link, new orders count + flash + sound,
// read / clear actions, logout hygiene, and recovery from an expired socket
// token.
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NotificationProvider, useNotifications } from '@/context/NotificationContext';
import { useQueryClient } from '@tanstack/react-query';

const mockAuth = { isAuthenticated: true, user: { permissions: ['orders.view'] } };
jest.mock('@/context/AuthContext', () => ({ useAuthContext: () => mockAuth }));
jest.mock('react-hot-toast', () => {
  const t = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() });
  return { __esModule: true, default: t };
});
const mockHandlers: Record<string, (d: Record<string, unknown>) => void> = {};
const mockSocket = { connected: true, on: jest.fn((ev: string, fn: any) => { mockHandlers[`socket:${ev}`] = fn; }), off: jest.fn() };
jest.mock('@/services/socket', () => ({
  connectSocket: jest.fn(() => mockSocket),
  disconnectSocket: jest.fn(),
  reconnectSocket: jest.fn(),
  playNotificationSound: jest.fn(),
  onNewOrder: (fn: any) => { mockHandlers['order:new'] = fn; },
  onOrderStatusUpdated: (fn: any) => { mockHandlers['order:status_updated'] = fn; },
  onOrderCancelled: (fn: any) => { mockHandlers['order:cancelled'] = fn; },
  onSocketEvent: (ev: string, fn: any) => { mockHandlers[ev] = fn; },
  offSocketEvent: jest.fn(),
}));
jest.mock('@/lib/adminTokenRefresh', () => ({ getValidAdminAccessToken: jest.fn(async () => 'tok') }));

const toast = require('react-hot-toast').default;
const socketSvc = require('@/services/socket');
const { getValidAdminAccessToken } = require('@/lib/adminTokenRefresh');

function Probe() {
  const n = useNotifications();
  return (
    <div>
      <p data-testid="unread">{n.unreadCount}</p>
      <p data-testid="live">{String(n.isSocketConnected)}</p>
      <p data-testid="new">{n.newOrderCount}</p>
      <p data-testid="flash">{[...n.flashingOrderIds].join(',')}</p>
      <ul>{n.notifications.map((x) => <li key={x.id} data-link={x.link ?? ''} data-read={String(x.read)}>{x.title}|{x.message}</li>)}</ul>
      <button onClick={() => n.notifications[0] && n.markAsRead(n.notifications[0].id)}>read first</button>
      <button onClick={n.markAllAsRead}>read all</button>
      <button onClick={n.clearNewOrderAlerts}>clear orders</button>
    </div>
  );
}

const renderProvider = () => render(<NotificationProvider><Probe /></NotificationProvider>);
const ready = async () => waitFor(() => expect(mockHandlers['order:new']).toBeDefined());
const fire = (ev: string, data: Record<string, unknown>) => act(() => mockHandlers[ev](data));
const items = () => screen.queryAllByRole('listitem');

beforeEach(() => {
  mockAuth.isAuthenticated = true;
  mockAuth.user = { permissions: ['orders.view'] };
  for (const k of Object.keys(mockHandlers)) delete mockHandlers[k];
  (localStorage.getItem as jest.Mock).mockReturnValue(null);
});

describe('incoming events', () => {
  it('a new order: stored, counted, flashed, toast, lists refreshed (NewOrderAlarm makes the sound)', async () => {
    const qc = useQueryClient();
    renderProvider();
    await ready();
    fire('order:new', { orderId: 'o1', orderNumber: 'ORD-7' });
    expect(items()[0]).toHaveTextContent('New order|New order #ORD-7 received');
    expect(screen.getByTestId('unread')).toHaveTextContent('1');
    expect(screen.getByTestId('new')).toHaveTextContent('1');
    expect(screen.getByTestId('flash')).toHaveTextContent('o1');
    expect(socketSvc.playNotificationSound).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('New order #ORD-7 received', expect.anything());
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['orders'] });
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['badge-counts'] });
    expect(localStorage.setItem).toHaveBeenCalledWith('freshbazar-admin-notifications', expect.stringContaining('ORD-7'));
  });

  it('an urgent order gets the loud urgent alert', async () => {
    renderProvider();
    await ready();
    fire('order:new', { orderNumber: 'ORD-8', isUrgent: true });
    expect(toast).toHaveBeenCalledWith('⚡ Urgent order #ORD-8 is Placed', expect.objectContaining({ duration: 9000 }));
    expect(items()[0]).toHaveTextContent('Urgent order placed');
  });

  it('a rider problem links to the order (or to atta requests for an atta job)', async () => {
    renderProvider();
    await ready();
    fire('rider:task_failed', { orderId: 'o1', orderNumber: 'ORD 9', riderName: 'Bilal', notes: 'Customer not home' });
    expect(items()[0]).toHaveTextContent('Rider reported a problem|Bilal could not complete #ORD 9 — Customer not home');
    expect(items()[0]).toHaveAttribute('data-link', '/admin/orders?search=ORD%209');
    fire('rider:task_failed', { attaRequestId: 'at1', orderNumber: 'ATA-1' });
    expect(items()[0]).toHaveAttribute('data-link', '/admin/atta-requests');
    expect(toast.error).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['order:status_updated', { orderNumber: 'ORD-1' }, 'Order updated|Order #ORD-1 status updated', ''],
    ['order:cancelled', { orderNumber: 'ORD-2' }, 'Order cancelled|Order #ORD-2 was cancelled', ''],
    ['complaint:new', {}, 'New complaint|A new complaint was filed', '/admin/complaints'],
    ['review:new', {}, 'New review|A new review was submitted', '/admin/reviews'],
    ['rider:application', {}, 'New rider application|A new rider application was received', '/admin/riders-hub'],
    ['restaurant:application', { businessName: 'Dhaba One' }, 'New restaurant request|Dhaba One requested to join', '/admin/restaurants'],
    ['reconciliation:alert', { anomalyCount: 3 }, 'Owner checks: please review|3 issue(s) found in the stock & cash check', '/admin/owner-checks'],
    ['job:failed', { label: 'Daily books check', message: 'DB timeout' }, 'Daily books check did not run|DB timeout', '/admin/owner-checks'],
    ['ocp:shortage', { productName: 'Aloo' }, 'OCP stock shortage|Aloo is short at an OCP', '/admin/ocp'],
    ['rider:sync_issue', { orderId: 'o4', orderNumber: 'ORD-4', message: 'Bilal: delivery of #ORD-4 was not recorded' }, "Rider's entry was not recorded|Bilal: delivery of #ORD-4 was not recorded", '/admin/orders?search=ORD-4'],
    ['rider:sync_issue', { attaRequestId: 'at4', orderNumber: 'ATA-4' }, "Rider's entry was not recorded|A rider's delivery entry was refused — please check with the rider", '/admin/atta-requests'],
    ['rider:password_request', { message: 'Bilal forgot the password and asks for a new one.' }, 'Rider needs a new password|Bilal forgot the password', '/admin/riders'],
    ['rider:location_lost', { message: 'Bilal is off duty with 2 order(s) in hand — location is switched off on the phone. Please call them.' }, 'Rider cannot be followed|Bilal is off duty with 2 order(s) in hand', '/admin/riders'],
    ['rider:arrived', { orderNumber: 'R-5' }, 'Rider at the door|A rider has arrived at a restaurant', '/admin/orders?search=R-5'],
  ])('%s becomes "%s"', async (ev, data, text, link) => {
    renderProvider();
    await ready();
    fire(ev, data as Record<string, unknown>);
    expect(items()[0]).toHaveTextContent(text);
    expect(items()[0]).toHaveAttribute('data-link', link);
  });
});

describe('a rider hands in cash', () => {
  const event = { riderId: 'r1', declared: 1500, message: 'Bilal says he handed in Rs 1,500' };

  it('who may receive it is alerted, and the waiting list and badge refresh', async () => {
    mockAuth.user = { permissions: ['finance.rider_cash.receive'] };
    const qc = useQueryClient();
    renderProvider();
    await ready();
    fire('rider:cash_hand_in', event);
    expect(items()[0]).toHaveTextContent('Rider handed in cash|Bilal says he handed in Rs 1,500');
    expect(items()[0]).toHaveAttribute('data-link', '/admin/riders-hub');
    expect(socketSvc.playNotificationSound).toHaveBeenCalled();
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['rider-cash-waiting'] });
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['badge-counts'] });
    // closed by a colleague: the row goes, no second alert
    fire('rider:cash_hand_in_closed', { riderId: 'r1', status: 'received' });
    expect(items()).toHaveLength(1);
  });

  it('others are not disturbed', async () => {
    renderProvider(); // orders.view only
    await ready();
    fire('rider:cash_hand_in', event);
    expect(items()).toHaveLength(0);
    expect(socketSvc.playNotificationSound).not.toHaveBeenCalled();
  });
});

describe('a role without orders.view', () => {
  it('gets no order notices, but still the others', async () => {
    mockAuth.user = { permissions: ['reviews.view'] };
    renderProvider();
    await ready();
    fire('order:new', { orderNumber: 'ORD-7' });
    fire('order:status_updated', { orderNumber: 'ORD-7' });
    fire('order:cancelled', { orderNumber: 'ORD-7' });
    expect(items()).toHaveLength(0);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    fire('complaint:new', {});
    expect(items()).toHaveLength(1);
    expect(socketSvc.playNotificationSound).toHaveBeenCalled();
  });
});

describe('reading and clearing', () => {
  it('read one, clear new-order alerts, read all', async () => {
    renderProvider();
    await ready();
    fire('order:new', { orderNumber: 'A' });
    fire('complaint:new', {});
    expect(screen.getByTestId('unread')).toHaveTextContent('2');
    fireEvent.click(screen.getByText('read first')); // newest = the complaint
    expect(screen.getByTestId('unread')).toHaveTextContent('1');
    fireEvent.click(screen.getByText('clear orders'));
    expect(screen.getByTestId('new')).toHaveTextContent('0');
    expect(screen.getByTestId('unread')).toHaveTextContent('0');
    fire('review:new', {});
    fireEvent.click(screen.getByText('read all'));
    expect(screen.getByTestId('unread')).toHaveTextContent('0');
  });

  it('keeps the stored list across a reload; a corrupt store is ignored', () => {
    (localStorage.getItem as jest.Mock).mockReturnValueOnce(JSON.stringify([{ id: 'x', type: 'review:new', title: 'Old', message: 'kept', read: false, createdAt: '' }]));
    const { unmount } = renderProvider();
    expect(items()[0]).toHaveTextContent('Old|kept');
    unmount();
    (localStorage.getItem as jest.Mock).mockReturnValueOnce('{not json');
    renderProvider();
    expect(items()).toHaveLength(0);
  });
});

describe('session', () => {
  it('logging out clears this admin\'s alerts (but a first load while signed out does not wipe the store)', async () => {
    mockAuth.isAuthenticated = false;
    const { rerender } = renderProvider();
    expect(localStorage.removeItem).not.toHaveBeenCalled();
    mockAuth.isAuthenticated = true;
    rerender(<NotificationProvider><Probe /></NotificationProvider>);
    await ready();
    fire('order:new', { orderNumber: 'A' });
    mockAuth.isAuthenticated = false;
    rerender(<NotificationProvider><Probe /></NotificationProvider>);
    expect(items()).toHaveLength(0);
    expect(localStorage.removeItem).toHaveBeenCalledWith('freshbazar-admin-notifications');
    expect(socketSvc.disconnectSocket).toHaveBeenCalled();
  });

  it('an expired socket token is renewed and the socket reconnects', async () => {
    renderProvider();
    await waitFor(() => expect(mockHandlers['socket:connect_error']).toBeDefined());
    act(() => mockHandlers['socket:disconnect']('transport close' as any));
    getValidAdminAccessToken.mockResolvedValueOnce('fresh-tok');
    await act(async () => { mockHandlers['socket:connect_error'](new Error('jwt expired') as any); });
    await waitFor(() => expect(socketSvc.reconnectSocket).toHaveBeenCalledWith('fresh-tok'));
  });

  it('back after an outage: the lists are loaded again', async () => {
    const qc = useQueryClient();
    renderProvider();
    await waitFor(() => expect(mockHandlers['socket:connect']).toBeDefined());
    expect(screen.getByTestId('live')).toHaveTextContent('true');
    (qc.invalidateQueries as jest.Mock).mockClear();
    act(() => mockHandlers['socket:disconnect']('ping timeout' as any));
    expect(screen.getByTestId('live')).toHaveTextContent('false');
    expect(qc.invalidateQueries).not.toHaveBeenCalled();
    act(() => mockHandlers['socket:connect'](undefined as any));
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['orders'] });
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['restaurant-orders'] });
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['badge-counts'] });
  });

  it('no session token yet → the listeners are there all the same, and it tries again', async () => {
    getValidAdminAccessToken.mockResolvedValueOnce(null);
    renderProvider();
    await ready();
    await waitFor(() => expect(getValidAdminAccessToken).toHaveBeenCalledTimes(1));
    expect(socketSvc.connectSocket).not.toHaveBeenCalled();
    await waitFor(() => expect(socketSvc.connectSocket).toHaveBeenCalledWith('tok'));
  });

  it('the hook outside the provider says so', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow('useNotifications must be used within NotificationProvider');
  });
});
