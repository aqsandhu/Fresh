// ============================================================================
// THE OFFICE CHANGES AN ORDER'S STATUS — one order, any allowed move.
//
// Abdul's rule (25 Dec 2026): staff pick the status from a list instead of
// clicking through every step. The steps were there against leakage, so the
// guard moved from "every click" to "what the move does":
//   • Skipping steps never skips the books. Cancelled gives stock, slot and
//     coupon back; delivered books the sale and names who holds the cash.
//   • Every change is a row in order_status_history (database trigger).
//   • Moves money or goods can hide behind need a reason, and above the daily
//     limit a second person (utils/adminApproval.ts). The owner needs none.
//   • Goods that left with a rider stay on the books until they come back.
// Single change, bulk change and "payment received" all end here.
// ============================================================================

import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { withTransaction, type DbRow } from '../config/database';
import { emitOrderUpdate, emitToUser, emitOrderEventToAdmins } from '../config/socket';
import { hasOrderCashReceivedColumn, hasOrderStatusHistory } from '../config/controlsSchema';
import { hasCatalogV2Columns } from '../config/catalogV2Schema';
import { hasRiderCashSettlementTables } from '../config/riderSchema';
import { approvalForValue } from './adminApproval';
import { assignRiderToOrder } from './assignRiderToOrder';
import { notifyOrderStatus } from './customerNotify';
import logger from './logger';
import { deductOcpStockOnDelivery } from './ocpStock';
import {
  isOfficeMoveAllowed, ORDER_STATUS_TIMESTAMPS, releaseOrderSeat, releaseOrderStock, restoreCouponUsage,
} from './orderStatus';
import { STATUS_REASONS } from './orderStatusReasons';
import { setStatusContext } from './orderStatusContext';
import { recordRefundDueOnCancel } from './refundDue';
import {
  cancelActiveRiderTasks, completeActiveRiderTasks, notifyRiderTasksCancelled, notifyRiderTasksClosed, type CancelledRiderTask,
} from './riderTaskEvents';
import { commitOrderSaleOnDelivery, undoOrderSale, writeOffOrderGoods } from './systemStock';
import { syncRiderAvailability } from './riderAvailability';

export interface StatusChange {
  status: string;
  reasonCode?: string | null;
  reason?: string | null;
  riderId?: string | null;
  /** Order was on the road: are the goods back in the shop? */
  goodsReturned?: boolean | null;
  /** The office itself took the cash ("Payment received"), whoever carried it. */
  officeTookCash?: boolean;
  /** Bulk: an order that never left cannot be marked delivered in a batch. */
  bulk?: boolean;
}

export type OrderRow = DbRow<{ id: string; order_number: string; user_id: string | null; status: string; city_id: string | null }>;
export interface StatusChangeResult { changed: boolean; from: string; order: OrderRow; warning: string | null }

export class StatusChangeError extends Error {
  constructor(message: string, readonly http: number, readonly code?: string) { super(message); }
}
const refuse = (http: number, message: string, code?: string): never => { throw new StatusChangeError(message, http, code); };

const words = (s: string): string => s.replace(/_/g, ' ');
const NOT_SENT = ['pending', 'confirmed', 'preparing', 'ready_for_pickup'];
const FLOW = ['confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery', 'delivered'];

interface LockedOrder {
  id: string; order_number: string; status: string; time_slot_id: string | null; requested_delivery_date: string | null;
  payment_status: string; payment_method: string; paid_amount: string; total_amount: string;
  rider_id: string | null; ocp_id: string | null; ready_at: string | null; delivered_at: string | null; delivered_by: string | null;
}

/** Text kept with the change: the picked reason plus what was typed. */
function reasonText(c: StatusChange): string | null {
  const label = c.reasonCode ? STATUS_REASONS[c.reasonCode] ?? '' : '';
  const note = (c.reason ?? '').trim();
  return [label, note].filter(Boolean).join(' — ').slice(0, 500) || null;
}

/** Second person for value that could leave unseen. The owner needs nobody. */
async function secondPerson(
  client: PoolClient, req: Request, value: number, kind: string, label: string, always = false
): Promise<{ approvedBy: string | null; approvedAt: string | null }> {
  if (req.user?.role === 'super_admin') return { approvedBy: null, approvedAt: null };
  return approvalForValue(client, req, value, { kind, label, always });
}

/** Times of the steps: skipped ones are filled, undone ones cleared. */
function timestampSql(to: string): string {
  const at = FLOW.indexOf(to);
  if (to === 'cancelled') return ', cancelled_at = NOW()';
  if (at < 0) return '';
  const sets = FLOW.map((s, i) => {
    const col = ORDER_STATUS_TIMESTAMPS[s];
    if (i < at) return `${col} = COALESCE(${col}, NOW())`;
    return i === at ? `${col} = NOW()` : `${col} = NULL`;
  });
  return `, ${sets.join(', ')}`;
}

/**
 * Did the goods ever leave the shelf? Going back a step clears the step times,
 * so the written history decides: otherwise "ready → confirmed → cancelled"
 * would cancel packed goods with no second person.
 */
async function wasEverPacked(client: PoolClient, o: LockedOrder, historyReady: boolean): Promise<boolean> {
  if (o.ready_at || o.status === 'out_for_delivery') return true;
  if (!historyReady) return false;
  const h = await client.query(
    `SELECT 1 FROM order_status_history WHERE order_id = $1 AND to_status IN ('ready_for_pickup', 'out_for_delivery', 'delivered') LIMIT 1`,
    [o.id]
  );
  return h.rows.length > 0;
}

async function guardUndoDelivered(client: PoolClient, o: LockedOrder): Promise<void> {
  if (o.ocp_id) refuse(409, 'This order was delivered by a collection point. Use the complaint refund or a replacement instead.');
  if (o.delivered_at && Date.now() - new Date(o.delivered_at).getTime() > 7 * 24 * 3600 * 1000) {
    refuse(409, 'This order was delivered more than 7 days ago. Use the complaint refund instead.');
  }
  if (await hasRiderCashSettlementTables()) {
    const s = await client.query('SELECT 1 FROM rider_cash_settlement_orders WHERE order_id = $1 LIMIT 1', [o.id]);
    if (s.rows.length > 0) refuse(409, 'The cash of this order was already handed in and counted. Use the complaint refund instead.');
  }
  const refunds = (await hasCatalogV2Columns()) ? (await client.query('SELECT 1 FROM refunds WHERE order_id = $1 LIMIT 1', [o.id])).rows : [];
  if (refunds.length > 0) refuse(409, 'Money was already refunded on this order, so it cannot be reopened.');
}

export async function changeOrderStatus(req: Request, orderId: string, c: StatusChange): Promise<StatusChangeResult | null> {
  const to = c.status;
  const actor = req.user?.id ?? null;
  const reason = reasonText(c);
  const historyReady = await hasOrderStatusHistory();
  const cashCol = await hasOrderCashReceivedColumn();
  let stopped: CancelledRiderTask[] = [];
  let closed: CancelledRiderTask[] = [];
  let warning: string | null = null;

  // Out with a rider: the assignment does the whole job (task, pay, messages).
  if (to === 'out_for_delivery' && c.riderId) {
    const { order, rider, previousStatus } = await assignRiderToOrder(orderId, c.riderId, actor ?? undefined, { fromAnyStep: true, reason });
    const pay = parseFloat(String(order.rider_delivery_charge ?? '0')) || 0;
    return {
      changed: true, from: previousStatus, order,
      warning: pay > 0 ? null : `${rider.name} has no per-order pay set, so this delivery is recorded at Rs 0.`,
    };
  }

  const done = await withTransaction(async (client) => {
    const locked = await client.query(
      `SELECT id, order_number, status, time_slot_id, requested_delivery_date, payment_status, payment_method, paid_amount,
              total_amount, rider_id, ocp_id, ready_at, delivered_at, delivered_by
         FROM orders WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [orderId]
    );
    const o = locked.rows[0] as LockedOrder | undefined;
    if (!o) return null;
    const from = o.status;
    if (from === to && (!c.officeTookCash || o.payment_status === 'completed')) {
      return { changed: false, from, order: (await client.query('SELECT * FROM orders WHERE id = $1', [orderId])).rows[0] as OrderRow };
    }
    if (from !== to && !isOfficeMoveAllowed(from, to)) {
      refuse(409, ['cancelled', 'refunded'].includes(from)
        ? `Order #${o.order_number} is ${from} and closed. Make a new order for the customer instead.`
        : `An order that is ${words(from)} cannot be changed to ${words(to)}.`);
    }

    const total = parseFloat(o.total_amount) || 0;
    const backwards = FLOW.indexOf(to) >= 0 && FLOW.indexOf(from) > FLOW.indexOf(to);
    const neverLeft = to === 'delivered' && NOT_SENT.includes(from);
    const undoDelivered = from === 'delivered' && to !== 'delivered';
    const nobodyCarries = to === 'out_for_delivery' && !o.rider_id && !o.ocp_id;
    if (neverLeft && c.bulk) {
      refuse(409, `Order #${o.order_number} was never sent out. Open it alone to mark it delivered.`);
    }
    if (to === 'delivered' && o.payment_method !== 'cash_on_delivery' && o.payment_status !== 'completed' && !c.officeTookCash) {
      refuse(409, 'This order was not paid yet, so it cannot be marked delivered.');
    }
    if (!reason && (to === 'cancelled' || backwards || neverLeft || nobodyCarries)) {
      refuse(400, nobodyCarries
        ? 'Pick the rider, or write who is taking this order out.'
        : 'Choose or write the reason for this change.', 'REASON_REQUIRED');
    }
    // On the road → somebody has the goods in hand.
    const onTheRoad = from === 'out_for_delivery' && to !== 'delivered' && Boolean(o.rider_id);
    if (onTheRoad && typeof c.goodsReturned !== 'boolean') {
      refuse(400, 'The rider has the goods. Say whether they are back in the shop.', 'GOODS_QUESTION');
    }
    if (onTheRoad && to === 'ready_for_pickup' && c.goodsReturned !== true) {
      refuse(409, 'The order can go back to the shop only when the goods are back. To send it with someone else, pick the other rider.');
    }
    if (undoDelivered) await guardUndoDelivered(client, o);

    // Packed goods, or cash that was booked, disappearing from the books.
    let approval: { approvedBy: string | null; approvedAt: string | null } = { approvedBy: null, approvedAt: null };
    if (undoDelivered) {
      approval = await secondPerson(client, req, total, 'delivery_undo', `taking back "delivered" on order #${o.order_number}`, true);
    } else if (to === 'cancelled' && (await wasEverPacked(client, o, historyReady))) {
      approval = await secondPerson(client, req, total, 'packed_cancel', `cancelling packed order #${o.order_number}`);
    }

    const goodsDue = to === 'cancelled' && onTheRoad && c.goodsReturned === false && historyReady;
    if (historyReady) {
      await setStatusContext(client, {
        actorId: actor, actorRole: 'office', reasonCode: c.reasonCode, reason, approvedBy: approval.approvedBy,
        goodsReturned: onTheRoad ? c.goodsReturned : null,
      });
    }

    const params: unknown[] = [to, orderId];
    const p = (v: unknown): string => `$${params.push(v)}`;
    let sets = `status = $1${from === to ? '' : timestampSql(to)}, updated_at = NOW()`;
    if (to === 'delivered') {
      // COD handed over = cash collected. Whoever delivered holds it: the rider
      // (his dues), the collection point (its own collection), or this admin.
      const office = c.officeTookCash || (!o.rider_id && !o.ocp_id);
      const takesCash = c.officeTookCash || (o.payment_method === 'cash_on_delivery' && !o.ocp_id);
      if (takesCash) {
        sets += `, payment_status = 'completed'::payment_status, paid_amount = total_amount`;
        if (cashCol && office && o.payment_status !== 'completed') sets += `, cash_received_by = ${p(actor)}::uuid, cash_received_at = NOW()`;
      }
    } else if (undoDelivered) {
      sets += `, rider_id = NULL, rider_delivery_charge = 0, delivered_by = NULL`;
      if (o.payment_method === 'cash_on_delivery') {
        sets += `, payment_status = 'pending'::payment_status, paid_amount = 0${cashCol ? ', cash_received_by = NULL, cash_received_at = NULL' : ''}`;
      }
    } else if (to === 'ready_for_pickup' && from === 'out_for_delivery') {
      sets += `, rider_id = NULL, rider_delivery_charge = 0`;
    }
    if (to === 'cancelled') {
      sets += `, cancelled_by = ${p(actor)}::uuid, cancellation_reason = ${p(reason)}`;
      if (goodsDue) sets += `, goods_due_rider_id = rider_id, goods_due_since = NOW(), goods_due_outcome = NULL`;
    }
    const upd = await client.query(`UPDATE orders SET ${sets} WHERE id = $2 RETURNING *`, params);

    if (to === 'delivered') {
      closed = await completeActiveRiderTasks(client, orderId);
      await commitOrderSaleOnDelivery(client, orderId);
      await deductOcpStockOnDelivery(client, orderId);
    } else if (to === 'cancelled') {
      stopped = await cancelActiveRiderTasks(client, orderId, {
        note: goodsDue ? `Order cancelled: ${reason}. Bring the goods back to the shop.` : `Order cancelled: ${reason}`,
      });
      await recordRefundDueOnCancel(client, o);
      await releaseOrderSeat(client, o);
      await restoreCouponUsage(client, o);
      if (!goodsDue) await releaseOrderStock(client, o);
    } else if (undoDelivered) {
      await undoOrderSale(client, orderId);
      await client.query(
        `UPDATE rider_tasks SET status = 'failed', notes = CONCAT_WS(E'\\n', NULLIF(notes, ''), $2::text), updated_at = NOW()
          WHERE order_id = $1 AND status = 'completed'`,
        [orderId, `Not delivered: ${reason}`]
      );
      if (o.delivered_by) {
        await client.query('UPDATE riders SET total_deliveries = GREATEST(0, total_deliveries - 1), updated_at = NOW() WHERE id = $1', [o.delivered_by]);
      }
    } else if (from === 'out_for_delivery') {
      stopped = await cancelActiveRiderTasks(client, orderId, { note: `Brought back to the shop: ${reason}` });
      if (o.rider_id) await syncRiderAvailability(o.rider_id, client);
    }
    if (goodsDue) warning = 'The goods stay on the books until you confirm that the rider brought them back.';
    return { changed: true, from, order: upd.rows[0] as OrderRow };
  });

  if (!done) return null;
  if (done.changed) announce(req, done.order, done.from, to, reason, stopped, closed);
  return { ...done, warning };
}

/** Tell the customer, the rider and the other screens. After commit. */
function announce(
  req: Request, order: OrderRow, from: string, status: string, reason: string | null, stopped: CancelledRiderTask[], closed: CancelledRiderTask[]
): void {
  const ref = { id: order.id, order_number: order.order_number };
  logger.info('Order status changed', { orderId: order.id, from, to: status, by: req.user?.id });
  emitOrderUpdate(order.id, { orderId: order.id, status, reason, updatedBy: req.user?.id, updatedAt: new Date().toISOString() });
  if (order.user_id) {
    emitToUser(order.user_id, 'order:status_changed', {
      orderId: order.id, orderNumber: order.order_number, status, message: `Your order #${order.order_number} is now ${words(status)}`,
    });
  }
  // App closed / in background → push (honours the customer's switch).
  notifyOrderStatus(order, status, reason).catch(() => {});
  emitOrderEventToAdmins(order.id, 'order:status_updated', { orderId: order.id, orderNumber: order.order_number, status, updatedBy: req.user?.id });
  notifyRiderTasksCancelled(stopped, ref, reason);
  notifyRiderTasksClosed(closed, ref, `Order #${order.order_number} was marked delivered by the admin`);
}

/**
 * The goods of an order cancelled on the road: back in the shop (stock is
 * free again) or never came back (written off, always a second person).
 */
export async function closeGoodsDue(
  req: Request, orderId: string, c: { outcome: 'returned' | 'missing'; note?: string | null }
): Promise<{ order_number: string } | null> {
  if (!(await hasOrderStatusHistory())) refuse(503, 'This is being set up. Please try again shortly.');
  const note = (c.note ?? '').trim().slice(0, 300) || null;
  return withTransaction(async (client) => {
    const r = await client.query(
      `SELECT id, order_number, total_amount, goods_due_since, goods_due_outcome FROM orders
        WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [orderId]
    );
    const o = r.rows[0];
    if (!o) return null;
    if (!o.goods_due_since || o.goods_due_outcome) refuse(409, 'No goods are waiting to come back for this order.');
    if (c.outcome === 'missing') {
      if (!note) refuse(400, 'Write what happened to the goods.', 'REASON_REQUIRED');
      const a = await secondPerson(client, req, parseFloat(o.total_amount) || 0, 'goods_missing', `goods of order #${o.order_number} that never came back`, true);
      await deductOcpStockOnDelivery(client, orderId);
      await writeOffOrderGoods(client, {
        orderId, note: `Goods of cancelled order #${o.order_number} never came back: ${note}`,
        createdBy: req.user?.id ?? null, approvedBy: a.approvedBy, approvedAt: a.approvedAt,
      });
    } else {
      await releaseOrderStock(client, o);
    }
    await client.query(
      `UPDATE orders SET goods_due_outcome = $2, goods_due_closed_at = NOW(), goods_due_closed_by = $3, goods_due_note = $4, updated_at = NOW() WHERE id = $1`,
      [orderId, c.outcome, req.user?.id ?? null, note]
    );
    logger.info('Goods of a cancelled order closed', { orderId, outcome: c.outcome, by: req.user?.id });
    return { order_number: o.order_number as string };
  });
}
