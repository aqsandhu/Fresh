// The alarm's background check: both kinds of orders, and never a pop-up.
import axios, { type AxiosError } from 'axios';
import toast from 'react-hot-toast';
import { fetchPendingOrders, pingServer } from '@/services/pendingOrders.service';
import { apiClient } from '@/services/api';

const originalAdapter = apiClient.defaults.adapter;
const calls: Array<{ url?: string; params: Record<string, unknown> }> = [];
let respond: (params: Record<string, unknown>) => { status: number; data?: unknown } | null;

beforeEach(() => {
  calls.length = 0;
  jest.spyOn(toast, 'error').mockImplementation(() => 'id');
  apiClient.defaults.adapter = async (config) => {
    calls.push({ url: config.url, params: config.params ?? {} });
    const answer = respond(config.params ?? {});
    if (!answer) throw new axios.AxiosError('Network Error', 'ERR_NETWORK', config);
    const response = { ...answer, statusText: '', headers: {}, config } as AxiosError['response'];
    if (answer.status >= 400) throw new axios.AxiosError('refused', 'ERR', config, null, response);
    return response as never;
  };
});
afterEach(() => { apiClient.defaults.adapter = originalAdapter; });

const page = (orders: unknown[], total = orders.length) =>
  ({ status: 200, data: { success: true, data: { orders, pagination: { page: 1, limit: 50, total, total_pages: 1 } } } });

it('customer and restaurant orders together, only the pending ones', async () => {
  respond = (p) => p.restaurant
    ? page([{ id: 'r1', order_number: 'R-1', placed_at: '2026-12-25T09:00:00Z', customer_phone: 'x' }])
    : page([{ id: 'c1', order_number: 'C-1', placed_at: '2026-12-25T08:00:00Z', is_urgent_delivery: true }], 60);
  await expect(fetchPendingOrders()).resolves.toEqual({
    total: 61,
    orders: [
      { id: 'c1', orderNumber: 'C-1', placedAt: '2026-12-25T08:00:00Z', isUrgent: true },
      { id: 'r1', orderNumber: 'R-1', placedAt: '2026-12-25T09:00:00Z', isUrgent: undefined },
    ],
  });
  expect(calls.map((c) => c.url)).toEqual(['/admin/orders', '/admin/orders']);
  expect(calls.every((c) => c.params.status === 'pending')).toBe(true);
});

it.each([['no answer', null], ['a server error', { status: 500 }]])('%s: fails without a pop-up', async (_n, answer) => {
  respond = () => answer;
  await expect(fetchPendingOrders()).rejects.toBeDefined();
  await expect(pingServer()).rejects.toBeDefined();
  expect(toast.error).not.toHaveBeenCalled();
});

it('the right to see orders was taken away: nothing to ring, no pop-up', async () => {
  respond = () => ({ status: 403, data: { message: 'No permission' } });
  await expect(fetchPendingOrders()).resolves.toEqual({ orders: [], total: 0 });
  expect(toast.error).not.toHaveBeenCalled();
});

it('any other request still says why it failed', async () => {
  respond = () => ({ status: 403, data: { message: 'No permission' } });
  await expect(apiClient.get('/admin/orders')).rejects.toBeDefined();
  expect(toast.error).toHaveBeenCalledWith('No permission');
});
