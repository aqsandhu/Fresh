// Order status, payment received, bulk status, goods still with a rider, delete.

import { asCaughtError } from '../../../utils/caughtError';
import { Request, Response } from 'express';
import { query, withTransaction } from '../../../config/database';
import { asyncHandler } from '../../../middleware';
import { successResponse, notFoundResponse, errorResponse } from '../../../utils/response';
import logger from '../../../utils/logger';
import { resolveCityScope, orderInScope } from '../../../utils/cityScope';
import { QueuedForApproval } from '../../../utils/approvalQueue';
import { restoreOrderInventory } from '../../../utils/orderStatus';
import { changeOrderStatus, closeGoodsDue, type OrderRow, type StatusChange } from '../../../utils/orderStatusChange';
import { STATUS_REASONS } from '../../../utils/orderStatusReasons';
import { cancelActiveRiderTasks, notifyRiderTasksCancelled, CancelledRiderTask } from '../../../utils/riderTaskEvents';
import { hasOrderStatusHistory } from '../../../config/controlsSchema';
import { gradeMilestoneOnDelivery } from './shared';

/** StatusChangeError / assignment errors → the answer the panel shows. */
export function sendStatusError(res: Response, errCaught: unknown): void {
  const err = asCaughtError(errCaught);
  if (err?.http === 404) return notFoundResponse(res, err.message);
  if (err?.http) {
    res.status(err.http).json({ success: false, message: err.message, ...(err.code ? { code: err.code } : {}) });
    return;
  }
  throw errCaught;
}

export const changeOf = (req: Request): StatusChange => ({
  status: req.body.status,
  reasonCode: req.body.reason_code ?? null,
  reason: req.body.reason ?? null,
  riderId: req.body.rider_id ?? null,
  goodsReturned: typeof req.body.goods_returned === 'boolean' ? req.body.goods_returned : null,
});

/**
 * Change an order's status — any allowed move in one go.
 * PUT /api/admin/orders/:id/status
 *   { status, reason_code?, reason?, rider_id?, goods_returned? }
 * What each move does: utils/orderStatusChange.ts.
 */
export const updateOrderStatus = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;

  // Money never leaves through a bare status flip: a refund must go through
  // the complaint refund (reason + cap + second admin for large amounts) so it
  // is recorded with who did it. (The validator rejects 'refunded' too.)
  if (req.body.status === 'refunded') {
    return errorResponse(res, 'Use the complaint refund to return money (it records the reason and approval).', 400);
  }

  const scope = await resolveCityScope(req);
  if (!(await orderInScope(scope, id))) return notFoundResponse(res, 'Order not found');
  try {
    const out = await changeOrderStatus(req, id, changeOf(req));
    if (!out) return notFoundResponse(res, 'Order not found');
    if (out.changed && out.order.status === 'delivered') gradeMilestoneOnDelivery(out.order);
    successResponse(res, { ...out.order, warning: out.warning }, 'Order status updated successfully');
  } catch (err: unknown) {
    sendStatusError(res, err);
  }
});

/**
 * Mark payment as received — the office took the cash itself, so the order is
 * delivered and paid and this admin holds the money. Same rules and record as
 * every other change (a reason when the order never left the shop).
 * PUT /api/admin/orders/:id/payment-received   { reason_code?, reason? }
 */
export const markPaymentReceived = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const scope = await resolveCityScope(req);
  if (!(await orderInScope(scope, id))) return notFoundResponse(res, 'Order not found');
  try {
    const out = await changeOrderStatus(req, id, {
      status: 'delivered', officeTookCash: true,
      reasonCode: STATUS_REASONS[req.body?.reason_code] !== undefined ? req.body.reason_code : null,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : null,
    });
    if (!out) return notFoundResponse(res, 'Order not found');
    if (out.changed && out.from !== 'delivered') gradeMilestoneOnDelivery(out.order);
    successResponse(res, out.order, 'Payment received and order marked as delivered');
  } catch (err: unknown) {
    sendStatusError(res, err);
  }
});

/**
 * The goods of an order cancelled on the road: did they come back?
 * POST /api/admin/orders/:id/goods-due   { outcome: 'returned' | 'missing', note? }
 */
export const closeOrderGoodsDue = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const scope = await resolveCityScope(req);
  if (!(await orderInScope(scope, id))) return notFoundResponse(res, 'Order not found');
  try {
    const out = await closeGoodsDue(req, id, { outcome: req.body.outcome, note: req.body.note });
    if (!out) return notFoundResponse(res, 'Order not found');
    successResponse(res, { id, outcome: req.body.outcome }, req.body.outcome === 'returned' ? 'Goods are back in stock' : 'Goods written off');
  } catch (err: unknown) {
    sendStatusError(res, err);
  }
});

/** This order's own request, so an entry of a batch can wait in the approval queue by itself. */
export function requestForOne(req: Request, id: string): Request {
  const { order_ids: _all, ...body } = req.body as Record<string, unknown>;
  return Object.assign(Object.create(req) as Request, {
    params: { id }, body, method: 'PUT', baseUrl: req.baseUrl, route: { path: '/orders/:id/status' },
  });
}

/**
 * The same change on many orders. Each order is its own transaction with its
 * own rules: what cannot change is left alone and listed with the reason.
 * PUT /api/admin/orders/bulk-status   { order_ids, status, reason_code?, reason?, rider_id? }
 */
export const bulkUpdateOrderStatus = asyncHandler(async (req: Request, res: Response) => {
  const ids = [...new Set((req.body.order_ids ?? []) as string[])];
  if (ids.length === 0) return errorResponse(res, 'At least one order ID is required', 400);
  const scope = await resolveCityScope(req);

  const orders: OrderRow[] = [];
  const skipped: { id: string; order_number: string | null; status: string | null; reason: string }[] = [];
  const waiting: { id: string; order_number: string | null }[] = [];
  for (const id of ids) {
    // City isolation: another city's order is simply not found.
    const row = (await orderInScope(scope, id))
      ? (await query(`SELECT order_number, status FROM orders WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0] as { order_number: string; status: string } | undefined
      : undefined;
    if (!row) { skipped.push({ id, order_number: null, status: null, reason: 'Order not found' }); continue; }
    const about = { id, order_number: String(row.order_number), status: String(row.status) };
    if (row.status === req.body.status) { skipped.push({ ...about, reason: 'Already in this status' }); continue; }
    try {
      const out = await changeOrderStatus(requestForOne(req, id), id, { ...changeOf(req), bulk: true });
      if (!out) { skipped.push({ ...about, reason: 'Order not found' }); continue; }
      orders.push(out.order);
      if (out.order.status === 'delivered') gradeMilestoneOnDelivery(out.order);
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      if (errCaught instanceof QueuedForApproval) waiting.push({ id, order_number: about.order_number });
      else if (err?.http) skipped.push({ ...about, reason: err.message || 'Not allowed' });
      else {
        // One broken order must not hide what already happened to the others.
        logger.error('Bulk status change failed for one order', { orderId: id, error: err?.message });
        skipped.push({ ...about, reason: 'Could not be changed. Try this order alone.' });
      }
    }
  }

  logger.info('Bulk order status updated', { count: orders.length, skipped: skipped.length, waiting: waiting.length, status: req.body.status, updatedBy: req.user?.id });
  const parts = [`${orders.length} order(s) updated`];
  if (waiting.length) parts.push(`${waiting.length} sent for approval`);
  if (skipped.length) parts.push(`${skipped.length} not changed`);
  successResponse(res, { updated: orders.length, skipped, waiting, orders }, parts.join(', '));
});

/**
 * Permanently delete an order (soft delete) — super admin only
 * DELETE /api/admin/orders/:id
 */

export const deleteOrder = asyncHandler(async (req: Request, res: Response) => {
  if (req.user?.role !== 'super_admin') {
    return errorResponse(res, 'Only super admins can delete orders', 403);
  }

  const { id } = req.params;

  // Soft-deleting a live order must release what it holds: reserved stock,
  // the slot seat and any rider task — otherwise the stock stays locked and the
  // rider keeps driving to an order nobody can see any more.
  let deletedRow: any = null;
  let cancelledRiderTasks: CancelledRiderTask[] = [];
  try {
  await withTransaction(async (client) => {
    const cur = await client.query(
      `SELECT id, order_number, status, time_slot_id, requested_delivery_date
         FROM orders WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [id]
    );
    if (cur.rows.length === 0) return;
    const order = cur.rows[0];
    // A delivered/refunded order is a financial record: deleting it removed
    // the sale from profit and from the rider's cash due while its stock had
    // already left. Cancel/refund paths keep the trail instead.
    if (order.status === 'delivered' || order.status === 'refunded') {
      throw Object.assign(new Error(`A ${order.status} order cannot be deleted — it is part of the books.`), { http: 409 });
    }
    const goods = (await hasOrderStatusHistory())
      ? await client.query(`SELECT 1 FROM orders WHERE id = $1 AND goods_due_since IS NOT NULL AND goods_due_outcome IS NULL`, [id])
      : { rows: [] };
    if (goods.rows.length > 0) {
      throw Object.assign(new Error('The goods of this order are still with a rider. Close that first.'), { http: 409 });
    }
    if (!['delivered', 'cancelled', 'refunded'].includes(order.status)) {
      cancelledRiderTasks = await cancelActiveRiderTasks(client, id, { note: 'Order deleted by admin' });
      await restoreOrderInventory(client, order);
    }
    const result = await client.query(
      `UPDATE orders SET deleted_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, order_number`,
      [id]
    );
    deletedRow = result.rows[0] ?? null;
  });
  } catch (errCaught: unknown) {
    const err = asCaughtError(errCaught);
    if (err?.http === 409) return errorResponse(res, err.message, 409);
    throw err;
  }

  if (!deletedRow) {
    return notFoundResponse(res, 'Order not found');
  }
  const result = { rows: [deletedRow] };
  if (cancelledRiderTasks.length > 0) {
    notifyRiderTasksCancelled(
      cancelledRiderTasks,
      { id, order_number: deletedRow.order_number },
      'Order deleted by admin'
    );
  }

  logger.info('Order deleted', {
    orderId: id,
    orderNumber: result.rows[0].order_number,
    deletedBy: req.user?.id,
  });

  successResponse(res, { id }, 'Order deleted successfully');
});

/**
 * Delete a customer address (soft delete) — super admin only
 * DELETE /api/admin/addresses/:id
 */
