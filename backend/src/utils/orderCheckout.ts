// ============================================================================
// ONE CHECKOUT = ONE ORDER (migration 80)
// ----------------------------------------------------------------------------
// The website and the app give each checkout an id and send it with the order.
// The first request with that id places the order; any repeat (the button
// pressed again on a weak signal, an automatic resend, the app reopened) is
// answered with the order that already exists.
//
// The id is stored in the order's own transaction, so a failure halfway leaves
// neither and the next press places the order normally. A request without an
// id (an older app version) is not touched by any of this.
// ============================================================================

import type { PoolClient } from 'pg';
import { asCaughtError } from './caughtError';
import { query } from '../config/database';
import logger from './logger';

export type CheckoutKind = 'order' | 'atta';

export interface CheckoutRef {
  /** users.id (customer, or the staff member typing the order in), or restaurants.id. */
  ownerId: string;
  /** What the checkout becomes: an order (default) or an Atta Chakki request. */
  kind?: CheckoutKind;
  /** Absent on older clients — then nothing here applies. */
  checkoutId?: string | null;
  contentTag?: string | null;
}

export interface CheckoutOrderRow {
  id: string;
  order_number: string;
  status: string;
  total_amount: string;
  placed_at: Date | string | null;
  content_tag: string | null;
}

let tableFound = false;

/** Is migration 80 there? Only "yes" is remembered, so one failed probe never switches the protection off for good. */
export async function hasOrderCheckouts(): Promise<boolean> {
  if (tableFound) return true;
  try {
    const r = await query(
      `SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'order_checkouts' LIMIT 1`
    );
    tableFound = (r.rowCount ?? 0) > 0;
  } catch (errCaught: unknown) {
    logger.warn('Could not probe order_checkouts', { message: asCaughtError(errCaught)?.message });
  }
  return tableFound;
}

const FIND_SQL: Record<CheckoutKind, string> = {
  order: `
  SELECT o.id, o.order_number, o.total_amount, o.placed_at, oc.content_tag,
         CASE WHEN o.deleted_at IS NOT NULL THEN 'cancelled' ELSE o.status::text END AS status
    FROM order_checkouts oc
    JOIN orders o ON o.id = oc.order_id
   WHERE oc.owner_id = $1 AND oc.checkout_id = $2`,
  atta: `
  SELECT ar.id, ar.request_number AS order_number, ar.total_amount, ar.created_at AS placed_at, oc.content_tag,
         ar.status::text AS status
    FROM order_checkouts oc
    JOIN atta_requests ar ON ar.id = oc.atta_request_id
   WHERE oc.owner_id = $1 AND oc.checkout_id = $2`,
};

/** The order this checkout already became, or null. */
export async function findCheckoutOrder(
  ownerId: string,
  checkoutId: string,
  kind: CheckoutKind = 'order'
): Promise<CheckoutOrderRow | null> {
  if (!(await hasOrderCheckouts())) return null;
  const r = await query(FIND_SQL[kind], [ownerId, checkoutId]);
  return (r.rows[0] as CheckoutOrderRow) ?? null;
}

/**
 * First step of placing an order. Two requests of the same checkout can arrive
 * at the same moment: the transaction lock lets one through and holds the other
 * until the first has finished — it then finds that order here (or, if the
 * first one failed, places the order itself).
 */
export async function claimCheckout(client: PoolClient, ref: CheckoutRef): Promise<CheckoutOrderRow | null> {
  if (!ref.checkoutId || !(await hasOrderCheckouts())) return null;
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('checkout:' || $1::text || ':' || $2::text, 0))`, [
    ref.ownerId,
    ref.checkoutId,
  ]);
  const r = await client.query(FIND_SQL[ref.kind ?? 'order'], [ref.ownerId, ref.checkoutId]);
  return (r.rows[0] as CheckoutOrderRow) ?? null;
}

/** Remember, inside the order's own transaction, which order this checkout became. */
export async function rememberCheckout(client: PoolClient, ref: CheckoutRef, targetId: string): Promise<void> {
  if (!ref.checkoutId || !(await hasOrderCheckouts())) return;
  await client.query(
    `INSERT INTO order_checkouts (owner_id, checkout_id, ${ref.kind === 'atta' ? 'atta_request_id' : 'order_id'}, content_tag)
     VALUES ($1, $2, $3, $4)`,
    [ref.ownerId, ref.checkoutId, targetId, ref.contentTag || null]
  );
}

/** What the client gets for a checkout that already has its order. */
export function checkoutReply(row: CheckoutOrderRow) {
  return {
    order: {
      id: row.id,
      order_number: row.order_number,
      status: row.status,
      total_amount: parseFloat(row.total_amount),
      placed_at: row.placed_at,
    },
    already_placed: true,
    content_tag: row.content_tag,
  };
}
