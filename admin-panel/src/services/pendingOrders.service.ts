import { apiClient, unwrap } from './api';
import type { PendingOrder, PendingOrders } from '@/lib/orderAlarm';
import type { ApiResponse, Order, PaginatedResponse } from '@/types';

/** Shorter than the usual 30 s: on a dead line the panel should say so soon. */
const TIMEOUT_MS = 10_000;

const statusOf = (err: unknown) => (err as { response?: { status?: number } } | null)?.response?.status;

async function pendingList(restaurant: boolean): Promise<PaginatedResponse<Order>> {
  const res = await apiClient.get<ApiResponse<PaginatedResponse<Order>>>('/admin/orders', {
    params: { status: 'pending', limit: 50, restaurant: restaurant || undefined },
    timeout: TIMEOUT_MS,
    quiet: 'all',
  });
  return unwrap(res.data);
}

/**
 * Unread (= pending) customer and restaurant orders of the admin's city — the
 * same orders the sidebar badge counts. Never shows an error pop-up.
 */
export async function fetchPendingOrders(): Promise<PendingOrders> {
  try {
    const lists = await Promise.all([pendingList(false), pendingList(true)]);
    const byId = new Map<string, PendingOrder>();
    for (const o of lists.flatMap((l) => l.orders ?? [])) {
      byId.set(o.id, { id: o.id, orderNumber: o.orderNumber, placedAt: o.placedAt, isUrgent: o.isUrgentDelivery });
    }
    return { orders: [...byId.values()], total: lists.reduce((n, l) => n + l.pagination.total, 0) };
  } catch (err) {
    // The role lost the right to see orders: nothing to ring, nothing to report.
    if (statusOf(err) === 403) return { orders: [], total: 0 };
    throw err;
  }
}

/** Is the server there? For admins who may not see orders. */
export async function pingServer(): Promise<PendingOrders> {
  await apiClient.get('/admin/badge-counts', { timeout: TIMEOUT_MS, quiet: 'all' });
  return { orders: [], total: 0 };
}
