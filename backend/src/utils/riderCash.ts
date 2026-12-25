// ============================================================================
// RIDER CASH — what a rider owes the office, delivery by delivery.
//
//   due of an order  = paid_amount − rider_delivery_charge (never below 0)
//   due of an atta   = paid_amount
//   still owed       = due − the settlement lines written for it; 0 once a line
//                      that `closes` it exists (every line did before migration 82)
//
// The office receives an AMOUNT; it is spread over the deliveries oldest first,
// so the sum of a settlement's lines is always exactly the cash received, and
// what stays owed keeps its real age. All sums are made in paisa.
//
// Everything that asks "how much does a rider still owe" (rider stats, the
// receive step, the corruption audit, deleting a rider) uses the SQL below, so
// they can never disagree.
// ============================================================================

import type { PoolClient } from 'pg';
import { query, type DbRow } from '../config/database';
import { hasAttaCashColumns, hasRiderCashHandIns, hasRiderCashSettlementTables } from '../config/riderSchema';
import { hasOrderCashReceivedColumn } from '../config/controlsSchema';

export const toPaisa = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
export const fromPaisa = (p: number): number => p / 100;

/** "Rs 1,250.50" — for messages people read. */
export const rsText = (amount: number): string =>
  `Rs ${amount.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** Nobody carries more than this; a typing mistake with extra zeros stops here. */
export const MAX_CASH_AMOUNT = 10_000_000;

/** A typed amount in rupees: > 0, whole paisa, not absurd. null = not usable. */
export function parseCashAmount(raw: unknown): number | null {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) return null;
  const amount = Number(text);
  return amount > 0 && amount <= MAX_CASH_AMOUNT ? amount : null;
}

// ── SQL pieces ──────────────────────────────────────────────────────────────

export interface CashSqlFlags {
  /** Settlement tables exist (migration 41). */
  settlements: boolean;
  /** Atta cash columns + lines exist (migration 57). */
  atta: boolean;
  /** Lines may cover part of a delivery (migration 82). */
  partial: boolean;
  /** orders.cash_received_by exists (migration 60). */
  officeCash: boolean;
}

export async function cashSqlFlags(): Promise<CashSqlFlags> {
  const [settlements, atta, partial, officeCash] = await Promise.all([
    hasRiderCashSettlementTables(),
    hasAttaCashColumns(),
    hasRiderCashHandIns(),
    hasOrderCashReceivedColumn(),
  ]);
  return { settlements, atta, partial, officeCash };
}

const linesJoin = (table: string, column: string, rowId: string, alias: string, partial: boolean) =>
  `LEFT JOIN LATERAL (
     SELECT COALESCE(SUM(l.amount), 0) AS given, COALESCE(BOOL_OR(${partial ? 'l.closes' : 'TRUE'}), FALSE) AS closed
       FROM ${table} l WHERE l.${column} = ${rowId}
   ) ${alias} ON TRUE`;

/** Joins `cash` (given, closed) to `orders o`. */
export const orderCashJoin = (f: CashSqlFlags): string =>
  f.settlements
    ? linesJoin('rider_cash_settlement_orders', 'order_id', 'o.id', 'cash', f.partial)
    : 'CROSS JOIN (SELECT 0::numeric AS given, FALSE AS closed) cash';

/** Joins `cash` (given, closed) to `atta_requests ar`. */
export const attaCashJoin = (f: CashSqlFlags): string =>
  linesJoin('rider_cash_settlement_atta', 'atta_request_id', 'ar.id', 'cash', f.partial);

/** A delivered cash order whose money the rider took (not a collection point, not the office). */
export const riderHeldOrder = (f: CashSqlFlags): string =>
  `o.payment_method = 'cash_on_delivery' AND o.payment_status = 'completed' AND o.ocp_id IS NULL${
    f.officeCash ? ' AND o.cash_received_by IS NULL' : ''
  }`;

const stillOwed = (due: string) => `(CASE WHEN cash.closed THEN 0 ELSE GREATEST(${due} - cash.given, 0) END)`;
/** Still owed on an order (needs orderCashJoin). */
export const ORDER_OWED = stillOwed('GREATEST(o.paid_amount - COALESCE(o.rider_delivery_charge, 0), 0)');
/** Still owed on an atta delivery (needs attaCashJoin). */
export const ATTA_OWED = stillOwed('ar.paid_amount');

export const ORDER_DELIVERED_AT = 'COALESCE(o.delivered_at, o.updated_at)';
export const ATTA_DELIVERED_AT = 'COALESCE(ar.delivered_at, ar.updated_at)';

// ── The open deliveries of one rider ────────────────────────────────────────

export interface CashLine {
  kind: 'order' | 'atta';
  id: string;
  /** Still owed on it, in paisa (0 = nothing to pay, but not closed yet). */
  owed: number;
  at: string | null;
}

/**
 * Every delivery of the rider that is not closed yet, oldest first. Call it
 * inside a transaction that holds the rider's row lock: the lines stay as they
 * are until the caller commits.
 */
export async function openCashLines(client: PoolClient, riderId: string, f: CashSqlFlags): Promise<CashLine[]> {
  const read = async (kind: CashLine['kind'], sql: string): Promise<CashLine[]> => {
    const r = await client.query<{ id: string; owed: string; at: Date | null }>(sql, [riderId]);
    return r.rows.map((x) => ({ kind, id: x.id, owed: toPaisa(x.owed), at: x.at ? new Date(x.at).toISOString() : null }));
  };
  const orders = await read(
    'order',
    `SELECT o.id, ${ORDER_OWED} AS owed, ${ORDER_DELIVERED_AT} AS at
       FROM orders o ${orderCashJoin(f)}
      WHERE o.rider_id = $1 AND o.status = 'delivered' AND o.deleted_at IS NULL
        AND ${riderHeldOrder(f)} AND NOT cash.closed
      ORDER BY o.id
        FOR UPDATE OF o`
  );
  const atta = f.atta && f.settlements
    ? await read(
      'atta',
      `SELECT ar.id, ${ATTA_OWED} AS owed, ${ATTA_DELIVERED_AT} AS at
         FROM atta_requests ar ${attaCashJoin(f)}
        WHERE ar.collected_by_rider_id = $1 AND ar.status = 'delivered' AND ar.paid_amount > 0 AND NOT cash.closed
        ORDER BY ar.id
          FOR UPDATE OF ar`
    )
    : [];
  const age = (l: CashLine) => (l.at ? Date.parse(l.at) : 0);
  return [...orders, ...atta].sort((a, b) => age(a) - age(b) || a.id.localeCompare(b.id));
}

export const owedPaisa = (lines: Pick<CashLine, 'owed'>[]): number => lines.reduce((sum, l) => sum + l.owed, 0);

export interface AllocatedLine {
  kind: CashLine['kind'];
  id: string;
  amount: number;
  closes: boolean;
}

/**
 * Spread `received` (paisa) over the deliveries, oldest first. The amounts add
 * up to exactly `received`; only the last delivery reached can stay open.
 * Deliveries with nothing to pay (his pay was as much as the cash) are closed
 * along the way.
 */
export function allocateOldestFirst(lines: CashLine[], received: number): AllocatedLine[] {
  if (received > owedPaisa(lines)) throw new Error('received is more than what is owed');
  const out: AllocatedLine[] = [];
  let left = received;
  for (const l of lines) {
    const amount = Math.min(l.owed, left);
    if (amount === 0 && l.owed > 0) continue;
    out.push({ kind: l.kind, id: l.id, amount, closes: amount === l.owed });
    left -= amount;
  }
  return out;
}

/** Write a settlement's lines. */
export async function writeSettlementLines(
  client: PoolClient, settlementId: string, lines: AllocatedLine[], f: CashSqlFlags
): Promise<void> {
  for (const l of lines) {
    const [table, column] = l.kind === 'order'
      ? ['rider_cash_settlement_orders', 'order_id']
      : ['rider_cash_settlement_atta', 'atta_request_id'];
    await client.query(
      `INSERT INTO ${table} (settlement_id, ${column}, amount${f.partial ? ', closes' : ''}) VALUES ($1, $2, $3${f.partial ? ', $4' : ''})`,
      f.partial ? [settlementId, l.id, fromPaisa(l.amount), l.closes] : [settlementId, l.id, fromPaisa(l.amount)]
    );
  }
}

// ── Position + history, the same for the rider app and the admin panel ──────

export interface RiderCashOwed {
  owed: number;
  /** Deliveries that still owe something. */
  deliveries: number;
  oldest_at: string | null;
}

export async function riderCashOwed(riderId: string): Promise<RiderCashOwed> {
  const f = await cashSqlFlags();
  const attaSql = f.atta && f.settlements
    ? `UNION ALL
       SELECT ${ATTA_OWED} AS owed, ${ATTA_DELIVERED_AT} AS at FROM atta_requests ar ${attaCashJoin(f)}
        WHERE ar.collected_by_rider_id = $1 AND ar.status = 'delivered'`
    : '';
  const r = await query<{ owed: string; n: number; oldest: Date | null }>(
    `SELECT COALESCE(SUM(x.owed), 0) AS owed, COUNT(*)::int AS n, MIN(x.at) AS oldest
       FROM (SELECT ${ORDER_OWED} AS owed, ${ORDER_DELIVERED_AT} AS at FROM orders o ${orderCashJoin(f)}
              WHERE o.rider_id = $1 AND o.status = 'delivered' AND o.deleted_at IS NULL AND ${riderHeldOrder(f)}
             ${attaSql}) x
      WHERE x.owed > 0`,
    [riderId]
  );
  const row = r.rows[0];
  return {
    owed: fromPaisa(toPaisa(row?.owed)),
    deliveries: Number(row?.n || 0),
    oldest_at: row?.oldest ? new Date(row.oldest).toISOString() : null,
  };
}

export type HandOverStatus = 'waiting' | 'received' | 'received_with_difference' | 'rejected' | 'cancelled';

export interface CashHandOver {
  id: string;
  /** null = the office received cash without the rider declaring it. */
  hand_in_id: string | null;
  status: HandOverStatus;
  /** When the rider sent it (or the office received it, if he never declared). */
  at: string;
  decided_at: string | null;
  declared: number | null;
  received: number | null;
  /** received − declared; null when there is nothing to compare. */
  difference: number | null;
  owed_before: number | null;
  /** What stayed owed after it. */
  still_owed: number | null;
  received_by_name: string | null;
  rider_note: string | null;
  office_note: string | null;
  order_count: number;
  atta_count: number;
}

const money = (v: unknown): number | null => (v === null || v === undefined ? null : fromPaisa(toPaisa(v)));

/** Newest first: hand-ins (any state) and cash received without one. */
export async function riderCashHistory(riderId: string, limit = 50): Promise<CashHandOver[]> {
  const f = await cashSqlFlags();
  if (!f.settlements) return [];
  const counts = `(SELECT COUNT(*)::int FROM rider_cash_settlement_orders so WHERE so.settlement_id = s.id) AS order_count,
            ${f.atta ? '(SELECT COUNT(*)::int FROM rider_cash_settlement_atta sa WHERE sa.settlement_id = s.id)' : '0'} AS atta_count`;
  const r = await query<DbRow>(
    f.partial
      ? `SELECT * FROM (
           SELECT s.id, h.id AS hand_in_id, 'received' AS status, COALESCE(h.created_at, s.received_at) AS at, s.received_at AS decided_at,
                  h.declared_amount AS declared, s.amount AS received, s.owed_before,
                  u.full_name AS received_by_name, h.note AS rider_note, s.note AS office_note, ${counts}
             FROM rider_cash_settlements s
             LEFT JOIN rider_cash_hand_ins h ON h.settlement_id = s.id
             LEFT JOIN users u ON u.id = s.received_by
            WHERE s.rider_id = $1 AND s.status = 'received'
           UNION ALL
           SELECT h.id, h.id, h.status, h.created_at, h.decided_at, h.declared_amount, NULL, NULL,
                  u.full_name, h.note, h.decision_note, 0, 0
             FROM rider_cash_hand_ins h
             LEFT JOIN users u ON u.id = h.decided_by AND h.status <> 'cancelled'
            WHERE h.rider_id = $1 AND h.settlement_id IS NULL
         ) x ORDER BY COALESCE(x.decided_at, x.at) DESC, x.id LIMIT $2`
      : `SELECT s.id, NULL AS hand_in_id, 'received' AS status, s.received_at AS at, s.received_at AS decided_at,
                NULL AS declared, s.amount AS received, NULL AS owed_before,
                u.full_name AS received_by_name, NULL AS rider_note, s.note AS office_note, ${counts}
           FROM rider_cash_settlements s LEFT JOIN users u ON u.id = s.received_by
          WHERE s.rider_id = $1 AND s.status = 'received'
          ORDER BY s.received_at DESC LIMIT $2`,
    [riderId, limit]
  );
  return r.rows.map((x) => {
    const declared = money(x.declared);
    const received = money(x.received);
    const owedBefore = money(x.owed_before);
    const difference = declared !== null && received !== null ? fromPaisa(toPaisa(received) - toPaisa(declared)) : null;
    return {
      id: String(x.id),
      hand_in_id: (x.hand_in_id as string | null) ?? null,
      status: x.status === 'received' && difference ? 'received_with_difference' : (x.status as HandOverStatus),
      at: new Date(x.at as string).toISOString(),
      decided_at: x.decided_at ? new Date(x.decided_at as string).toISOString() : null,
      declared,
      received,
      difference,
      owed_before: owedBefore,
      still_owed: owedBefore !== null && received !== null ? fromPaisa(toPaisa(owedBefore) - toPaisa(received)) : null,
      received_by_name: (x.received_by_name as string | null) ?? null,
      rider_note: (x.rider_note as string | null) ?? null,
      office_note: (x.office_note as string | null) ?? null,
      order_count: Number(x.order_count) || 0,
      atta_count: Number(x.atta_count) || 0,
    };
  });
}

/** Everything a cash screen shows for one rider. */
export async function riderCashOverview(riderId: string) {
  const [supported, owed, history] = await Promise.all([hasRiderCashHandIns(), riderCashOwed(riderId), riderCashHistory(riderId)]);
  return {
    /** false until migration 82 has run: only "receive everything" works then. */
    supported,
    ...owed,
    waiting: history.find((h) => h.status === 'waiting') ?? null,
    history: history.filter((h) => h.status !== 'waiting'),
  };
}
