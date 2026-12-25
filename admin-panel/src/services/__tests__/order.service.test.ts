import { mockApi, resetApiMocks } from './testApiMock';

jest.mock('@/services/api', () => require('./testApiMock').apiModuleMock());

import { orderService } from '@/services/order.service';
import { QueuedForApproval } from '@/lib/approvalQueue';
import { isOrderSeen } from '@/lib/seenOrders';


// The error-path tests make the service log its error (console.error) on
// purpose; keep that out of the test output so real warnings stand out.
let consoleErrorSpy: jest.SpyInstance;
beforeEach(() => {
  consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => consoleErrorSpy.mockRestore());

describe('orderService', () => {
  beforeEach(() => resetApiMocks());

  it('getOrders passes filters through to /admin/orders and unwraps data', async () => {
    const page = { orders: [{ id: 'o1' }], pagination: { total: 1 } };
    mockApi.get.mockResolvedValue({ success: true, data: page });

    const result = await orderService.getOrders({ page: 2, status: 'pending' });

    expect(mockApi.get).toHaveBeenCalledWith('/admin/orders', { page: 2, status: 'pending' });
    expect(result).toEqual(page);
  });

  it('getOrders surfaces the backend message on failure', async () => {
    mockApi.get.mockRejectedValue({ response: { data: { message: 'Not allowed' } } });

    await expect(orderService.getOrders()).rejects.toThrow('Not allowed');
  });

  it('getOrders falls back to a generic message when the error is opaque', async () => {
    mockApi.get.mockRejectedValue(new Error('network down'));

    await expect(orderService.getOrders()).rejects.toThrow('Failed to fetch orders');
  });

  it('getOrderById requests the specific order', async () => {
    mockApi.get.mockResolvedValue({ success: true, data: { id: 'o9' } });

    const order = await orderService.getOrderById('o9');

    expect(mockApi.get).toHaveBeenCalledWith('/admin/orders/o9');
    expect(order).toEqual({ id: 'o9' });
  });

  it('a change that waits for a second person stays marked as waiting (it is not an error)', async () => {
    mockApi.put.mockRejectedValue(new QueuedForApproval('Waiting for approval', 'q1'));
    await expect(orderService.updateOrderStatus('o1', { status: 'cancelled' })).rejects.toBeInstanceOf(QueuedForApproval);
    mockApi.post.mockRejectedValue(new QueuedForApproval('Waiting for approval', 'q2'));
    await expect(orderService.closeGoodsDue('o1', 'missing')).rejects.toBeInstanceOf(QueuedForApproval);
  });

  it('a batch tells which orders were changed, skipped and are waiting', async () => {
    mockApi.put.mockResolvedValue({ success: true, data: { updated: 1, skipped: [{ id: 'o2', orderNumber: 'B', reason: 'x' }] } });
    const r = await orderService.bulkUpdateOrderStatus(['o1', 'o2'], { status: 'preparing' });
    expect(mockApi.put).toHaveBeenCalledWith('/admin/orders/bulk-status', { orderIds: ['o1', 'o2'], status: 'preparing' });
    expect(r).toEqual({ updated: 1, skipped: [{ id: 'o2', orderNumber: 'B', reason: 'x' }], waiting: [] });
  });

  it('updateOrderStatus PUTs the change to the status endpoint', async () => {
    mockApi.put.mockResolvedValue({ success: true, data: { id: 'o1', status: 'cancelled' } });

    const change = { status: 'cancelled' as const, reasonCode: 'customer_asked', goodsReturned: true };
    const { order, warning } = await orderService.updateOrderStatus('o1', change);

    expect(mockApi.put).toHaveBeenCalledWith('/admin/orders/o1/status', change);
    expect(warning).toBeNull();
    expect(order).toEqual({ id: 'o1', status: 'cancelled' });
  });

  it('updateOrderStatus rejects with the backend message when the transition is refused', async () => {
    mockApi.put.mockRejectedValue({ response: { data: { message: 'Cannot cancel a delivered order' } } });

    await expect(orderService.updateOrderStatus('o1', { status: 'cancelled' })).rejects.toThrow(
      'Cannot cancel a delivered order'
    );
  });

  it('opening or moving an order on stops the new-order alarm for it — a failed call does not', async () => {
    mockApi.get.mockResolvedValueOnce({ success: true, data: { id: 'seen-1' } });
    await orderService.getOrderById('seen-1');
    mockApi.put.mockResolvedValue({ success: true, data: { id: 'x' } });
    await orderService.updateOrderStatus('seen-2', { status: 'confirmed' });
    await orderService.markPaymentReceived('seen-3');
    await orderService.bulkUpdateOrderStatus(['seen-4', 'seen-5'], { status: 'confirmed' });
    expect([1, 2, 3, 4, 5].map((n) => isOrderSeen(`seen-${n}`))).toEqual([true, true, true, true, true]);
    mockApi.get.mockRejectedValueOnce(new Error('network down'));
    await expect(orderService.getOrderById('unseen')).rejects.toThrow();
    expect(isOrderSeen('unseen')).toBe(false);
  });

  it('assignRider PUTs the rider id to the assign endpoint', async () => {
    mockApi.put.mockResolvedValue({ success: true, data: { id: 'o1', riderId: 'r1' } });

    await orderService.assignRider('o1', 'r1');

    expect(mockApi.put).toHaveBeenCalledWith('/admin/orders/o1/assign-rider', { riderId: 'r1' });
  });

  it('throws on an empty API envelope instead of returning undefined', async () => {
    mockApi.get.mockResolvedValue({ success: true });

    await expect(orderService.getOrderById('o1')).rejects.toThrow();
  });
});
