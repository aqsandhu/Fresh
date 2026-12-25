// ============================================================================
// ORDER STATUS STATE MACHINE + CANCELLATION SIDE-EFFECTS
// ----------------------------------------------------------------------------
// Single source of truth for which order-status transitions are legal and for
// the inventory/time-slot restore that must accompany every cancellation.
//
// Three paths can change an order's status — customer cancel, admin panel,
// and external webhooks. They previously each carried their own copy of this
// logic (or none at all: admin cancels never restored stock, silently
// shrinking inventory). Keep ALL of it here so the paths can't drift again.
// ============================================================================

import { PoolClient } from 'pg';
import { stockUnitsNeeded, qualityStockColumn } from './unitPricing';
import { hasQualityCatalogColumns } from '../config/productSchema';
import { hasCatalogV2Columns } from '../config/catalogV2Schema';
import { releaseProductReservation, undoWeighInStock } from './systemStock';
import { releaseTimeSlot } from './timeSlots';
import { hasCouponsTable } from './coupons';
import { hasUserCouponsTable } from './autoCoupons';

/**
 * Allowed forward transitions. Anything not in this map is rejected so no
 * caller (webhook OR admin) can jump an order from `pending` to `delivered`
 * or revive a cancelled/refunded one.
 */
export const ORDER_STATUS_TRANSITIONS: Record<string, string[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['ready_for_pickup', 'cancelled'],
  ready_for_pickup: ['out_for_delivery', 'cancelled'],
  // Cancellation is no longer allowed once an order is out for delivery — at
  // that point the OCP/rider is en route and stock is about to be consumed.
  out_for_delivery: ['delivered'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
};

/**
 * Where the OFFICE may move an order directly (his rule, 25 Dec 2026: one list,
 * no step-by-step clicking). Steps may be skipped and a wrong step corrected;
 * what a move does to stock, cash, rider and customer never is — see
 * utils/orderStatusChange.ts, the only caller. Webhooks, the rider app and
 * collection points keep the strict map above.
 */
export const OFFICE_ORDER_MOVES: Record<string, string[]> = {
  pending: ['confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery', 'delivered', 'cancelled'],
  confirmed: ['preparing', 'ready_for_pickup', 'out_for_delivery', 'delivered', 'cancelled'],
  preparing: ['ready_for_pickup', 'out_for_delivery', 'delivered', 'confirmed', 'cancelled'],
  ready_for_pickup: ['out_for_delivery', 'delivered', 'preparing', 'confirmed', 'cancelled'],
  out_for_delivery: ['delivered', 'ready_for_pickup', 'cancelled'],
  delivered: ['ready_for_pickup'],
  cancelled: [],
  refunded: [],
};

export function isOfficeMoveAllowed(from: string, to: string): boolean {
  return OFFICE_ORDER_MOVES[from]?.includes(to) ?? false;
}

export function isValidOrderTransition(from: string, to: string): boolean {
  if (from === to) return true;
  return ORDER_STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Column stamped alongside each status change (null = no timestamp column). */
export const ORDER_STATUS_TIMESTAMPS: Record<string, string> = {
  confirmed: 'confirmed_at',
  preparing: 'preparing_at',
  ready_for_pickup: 'ready_at',
  out_for_delivery: 'out_for_delivery_at',
  delivered: 'delivered_at',
  cancelled: 'cancelled_at',
};

/**
 * Undo the coupon side-effects recorded at checkout: drop the redemption row,
 * hand the usage counter back (floored at 0), and re-open any single-use
 * auto-coupon grant that this order consumed. No-op on databases that predate
 * the coupon migrations, so every cancel path can call it unconditionally.
 */
export async function restoreCouponUsage(
  client: PoolClient,
  order: { id: string }
): Promise<void> {
  if (!(await hasCouponsTable())) return;

  const redemption = await client.query(
    `DELETE FROM coupon_redemptions WHERE order_id = $1 RETURNING coupon_id`,
    [order.id]
  );

  for (const row of redemption.rows) {
    await client.query(
      'UPDATE coupons SET used_count = GREATEST(0, used_count - 1), updated_at = NOW() WHERE id = $1',
      [row.coupon_id]
    );
  }

  // Re-open consumed grants keyed by this order (reusable grants were never
  // flipped, so this only touches genuinely single-use redemptions).
  if (await hasUserCouponsTable()) {
    await client.query(
      `UPDATE user_coupons
          SET status = 'available', used_at = NULL, order_id = NULL
        WHERE order_id = $1 AND status = 'used'`,
      [order.id]
    );
  }
}

/**
 * Put back what an order consumed when it was created: product stock
 * (fraction-aware — half_kg restores 0.5 units) and its time-slot seat.
 *
 * MUST run inside the same transaction as the status flip to `cancelled`,
 * and only when the previous status was not already `cancelled` (the caller
 * holds the row lock that guarantees that check is race-free).
 */
export async function restoreOrderInventory(client: PoolClient, order: RestorableOrder): Promise<void> {
  await releaseOrderSeat(client, order);
  await releaseOrderStock(client, order);
  // Hand back any coupon the order consumed (no-op when coupon tables absent).
  await restoreCouponUsage(client, order);
}

export interface RestorableOrder {
  id: string;
  time_slot_id?: string | null;
  stock_reserved?: boolean;
  requested_delivery_date?: string | Date | null;
}

/** Give the delivery-slot seat back. */
export async function releaseOrderSeat(client: PoolClient, order: RestorableOrder): Promise<void> {
  if (order.time_slot_id) {
    // Release both the legacy global counter and the per-(slot, date) seat.
    await client.query(
      'UPDATE time_slots SET booked_orders = GREATEST(0, booked_orders - 1) WHERE id = $1',
      [order.time_slot_id]
    );
    let deliveryDate = order.requested_delivery_date ?? null;
    if (deliveryDate === undefined) deliveryDate = null;
    if (deliveryDate === null) {
      const d = await client.query('SELECT requested_delivery_date FROM orders WHERE id = $1', [order.id]);
      deliveryDate = d.rows[0]?.requested_delivery_date ?? null;
    }
    await releaseTimeSlot(client, { slotId: order.time_slot_id, deliveryDate });
  }
}

/** Put the order's goods back on the books (they are, or never left, the shelf). */
export async function releaseOrderStock(client: PoolClient, order: { id: string }): Promise<void> {
  const qualityReady = await hasQualityCatalogColumns();
  const catalogV2Ready = await hasCatalogV2Columns();

  // Catalog v2: a cancel before delivery only RELEASES the soft reservation
  // (on-hand was never decremented at placement). Whether this order is reserved
  // is read freshly + flipped off atomically so a double-cancel can't
  // double-release. Legacy (hard-deduct) orders fall back to the old restore.
  let reserved = false;
  if (catalogV2Ready) {
    const flip = await client.query(
      `UPDATE orders SET stock_reserved = FALSE WHERE id = $1 AND stock_reserved = TRUE RETURNING id`,
      [order.id]
    );
    reserved = (flip.rowCount ?? 0) > 0;
  }

  const items = await client.query(
    `SELECT product_id, quantity, unit${qualityReady ? ', quality' : ''} FROM order_items WHERE order_id = $1`,
    [order.id]
  );

  for (const item of items.rows) {
    // product_id is NULL when the product was permanently deleted — nothing to do.
    if (!item.product_id) continue;
    const amount = stockUnitsNeeded(item.quantity, item.unit);

    // order_count was incremented at checkout; hand it back so a cancelled
    // order doesn't keep inflating the popularity counter.
    await client.query(
      'UPDATE products SET order_count = GREATEST(0, order_count - $1) WHERE id = $2',
      [item.quantity, item.product_id]
    );

    if (reserved) {
      await releaseProductReservation(client, {
        productId: item.product_id, quality: item.quality, need: amount, orderId: order.id,
      });
      continue;
    }

    // Legacy restore: add the hard-deducted stock back into the same per-quality
    // bucket the order drew from. stock_status is a Quality-A flag only.
    const stockCol = qualityReady ? qualityStockColumn(item.quality) : 'stock_quantity';
    const statusSet =
      stockCol === 'stock_quantity'
        ? `, stock_status = CASE WHEN stock_quantity + $1 > 0 THEN 'active'::product_status ELSE 'out_of_stock'::product_status END`
        : '';
    await client.query(
      `UPDATE products
          SET ${stockCol} = ${stockCol} + $1${statusSet},
              updated_at = NOW()
        WHERE id = $2`,
      [amount, item.product_id]
    );
  }

  // Weighed lines: the weigh-in already moved (packed − ordered) weight in or
  // out of stock for good. The goods are back, so that is undone too — before
  // this, cancelling a weighed order left the shelf count wrong for ever (B4).
  if (reserved) await undoWeighInStock(client, order.id);
}
