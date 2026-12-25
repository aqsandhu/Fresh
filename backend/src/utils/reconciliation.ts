// ============================================================================
// RECONCILIATION ENGINE — the owner's automatic watchdog.
//
// Runs periodically (and on demand). It proves, WITHOUT anyone watching, that:
//  1) every change in physical on-hand stock was explained by the audited
//     ledger (a gap = stock moved outside the controlled path → leak/corruption),
//  2) money-exit activity (refunds, free/discounted orders, waste) is summarised,
//  3) any admin's weight edits are not systematically biased upward (catches the
//     "+1kg × many orders" skim that no single edit reveals),
//  4) no OCP is sitting on collected cash too long / has open shortages.
//
// When anything doesn't add up it raises an in-app owner alert (socket +
// persistent notification for super-admins). Delivery is intentionally
// dependency-free (no new email/WhatsApp secrets); a channel can be plugged in
// later at the single alert point below.
// ============================================================================

import { asCaughtError } from './caughtError';
import { query, type DbRow } from '../config/database';
import { emitToSuperAdmins } from '../config/socket';
import { hasStockCounts, hasOrderStatusHistory, hasOrderCashReceivedColumn } from '../config/controlsSchema';
import logger from './logger';
import { ensureReconciliationTables } from '../config/reconciliationSchema';
import { hasCatalogV2Columns } from '../config/catalogV2Schema';
import { hasOcpTables } from '../config/ocpSchema';
import { hasRiderCashHandIns } from '../config/riderSchema';

const EPS = 0.01;
const OCP_CASH_OVERDUE_DAYS = Math.max(1, Number(process.env.OCP_CASH_OVERDUE_DAYS || 3));
const WEIGHT_BIAS_ALERT_VALUE = Math.max(0, Number(process.env.WEIGHT_BIAS_ALERT_VALUE || 1000));
const WEIGHT_BIAS_WINDOW_DAYS = Math.max(1, Number(process.env.WEIGHT_BIAS_WINDOW_DAYS || 7));
const PURCHASE_WASTE_ALERT_PCT = Math.max(0, Number(process.env.PURCHASE_WASTE_ALERT_PCT || 15));
const PURCHASE_RATE_ALERT_PCT = Math.max(0, Number(process.env.PURCHASE_RATE_ALERT_PCT || 25));
const STOCK_COUNT_ALERT_VALUE = Math.max(0, Number(process.env.STOCK_COUNT_ALERT_VALUE || 500));

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface ReconciliationResult {
  ok: boolean;
  anomalyCount: number;
  summary: Record<string, unknown>;
  runId?: string;
}

export async function runReconciliation(opts: { createdBy?: string | null } = {}): Promise<ReconciliationResult> {
  if (!(await ensureReconciliationTables())) {
    return { ok: true, anomalyCount: 0, summary: { skipped: 'reconciliation tables unavailable' } };
  }

  const anomalies: Record<string, unknown>[] = [];

  // Window = since the previous run. First run only sets the baseline snapshot.
  const last = await query(`SELECT run_at FROM reconciliation_runs ORDER BY run_at DESC LIMIT 1`);
  const windowFrom: string | null = last.rows[0]?.run_at ?? null;

  // ── 1) STOCK CONSERVATION ──────────────────────────────────────────────────
  if (await hasCatalogV2Columns()) {
    const snapRes = await query(`SELECT product_id, quality, on_hand FROM stock_snapshots`);
    const snap = new Map<string, number>();
    for (const r of snapRes.rows) snap.set(`${r.product_id}:${r.quality}`, parseFloat(r.on_hand) || 0);

    const prodRes = await query(
      // Every product, switched on or off: stock of a product that was
      // switched off used to be skipped by both the comparison and the
      // snapshot, so goods could leave it unseen.
      `SELECT id, name_en, stock_quantity, stock_quantity_b, stock_quantity_c
         FROM products`
    );
    const ledgerRes = await query(
      `SELECT product_id, quality, COALESCE(SUM(delta), 0) AS total
         FROM stock_movements
        WHERE ($1::timestamptz IS NULL OR created_at > $1)
        GROUP BY product_id, quality`,
      [windowFrom]
    );
    const ledger = new Map<string, number>();
    for (const r of ledgerRes.rows) ledger.set(`${r.product_id}:${r.quality}`, parseFloat(r.total) || 0);

    const cols: [string, string][] = [['A', 'stock_quantity'], ['B', 'stock_quantity_b'], ['C', 'stock_quantity_c']];
    for (const p of prodRes.rows) {
      for (const [q, col] of cols) {
        const curr = parseFloat(p[col]) || 0;
        const key = `${p.id}:${q}`;
        const prev = snap.get(key);
        if (prev !== undefined) {
          const expected = ledger.get(key) || 0;
          const actual = curr - prev;
          if (Math.abs(actual - expected) > EPS) {
            anomalies.push({
              type: 'stock_drift',
              product_id: p.id, product: p.name_en, quality: q,
              expected_change: round2(expected), actual_change: round2(actual),
              unexplained: round2(actual - expected),
            });
          }
        }
        await query(
          `INSERT INTO stock_snapshots (product_id, quality, on_hand, taken_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (product_id, quality) DO UPDATE SET on_hand = EXCLUDED.on_hand, taken_at = NOW()`,
          [p.id, q, curr]
        );
      }
    }
  }

  // ── 2) MONEY-EXIT DIGEST (since the last run) ──────────────────────────────
  const since = windowFrom;

  let refunds = { count: 0, total: 0 };
  try {
    const r = await query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0) AS total
         FROM refunds WHERE ($1::timestamptz IS NULL OR created_at > $1)`,
      [since]
    );
    refunds = { count: Number(r.rows[0].count) || 0, total: round2(parseFloat(r.rows[0].total) || 0) };
  } catch { /* refunds table may not exist yet */ }

  let waste = { count: 0, qty: 0 };
  try {
    const w = await query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(-delta), 0) AS qty
         FROM stock_movements WHERE reason = 'waste' AND ($1::timestamptz IS NULL OR created_at > $1)`,
      [since]
    );
    waste = { count: Number(w.rows[0].count) || 0, qty: round2(parseFloat(w.rows[0].qty) || 0) };
  } catch { /* ignore */ }

  let discountedOrders = { count: 0 };
  try {
    const d = await query(
      `SELECT COUNT(*)::int AS count FROM orders
        WHERE replacement_for_order_id IS NOT NULL AND ($1::timestamptz IS NULL OR placed_at > $1)`,
      [since]
    );
    discountedOrders = { count: Number(d.rows[0].count) || 0 };
  } catch { /* column may not exist yet */ }

  // Weight edits per editor over a ROLLING window (default 7 days, not just
  // since the last run — small daily skims would otherwise never add up),
  // both directions: billing MORE than packed
  // (customer overcharged) and packing MORE than billed (goods given away —
  // the extra weight is even added back to system stock).
  const weightBias: unknown[] = [];
  try {
    const wb = await query(
      `SELECT e.edited_by, u.full_name AS editor, COUNT(*)::int AS edits,
              COALESCE(SUM(e.new_total - e.old_total), 0) AS net_value
         FROM order_item_weight_edits e
         LEFT JOIN users u ON u.id = e.edited_by
        WHERE e.created_at > NOW() - ($1 || ' days')::interval
        GROUP BY e.edited_by, u.full_name`,
      [String(WEIGHT_BIAS_WINDOW_DAYS)]
    );
    for (const r of wb.rows) {
      const net = round2(parseFloat(r.net_value) || 0);
      if (net >= WEIGHT_BIAS_ALERT_VALUE) {
        const entry = { edited_by: r.edited_by, editor: r.editor, edits: Number(r.edits), net_upward_value: net };
        weightBias.push(entry);
        anomalies.push({ type: 'weight_upward_bias', ...entry });
      } else if (net <= -WEIGHT_BIAS_ALERT_VALUE) {
        const entry = { edited_by: r.edited_by, editor: r.editor, edits: Number(r.edits), net_downward_value: -net };
        weightBias.push(entry);
        anomalies.push({ type: 'weight_downward_bias', ...entry });
      }
    }
  } catch { /* table may not exist yet */ }

  // Coupons that give away a lot (created since the last run) + how much
  // coupon discount was actually used.
  const coupons: { risky: Record<string, unknown>[]; discount_total: number } = { risky: [], discount_total: 0 };
  try {
    const rc = await query<DbRow<{ discount_value: string }>>(
      `SELECT c.id, c.code, c.discount_type, c.discount_value, c.max_discount_amount, c.usage_limit,
              c.created_by, u.full_name AS created_by_name
         FROM coupons c LEFT JOIN users u ON u.id = c.created_by
        WHERE ($1::timestamptz IS NULL OR c.created_at > $1)
          AND (
            (c.discount_type = 'percentage' AND (c.discount_value >= 50 OR (c.max_discount_amount IS NULL AND c.usage_limit IS NULL)))
            OR (c.discount_type = 'fixed' AND c.discount_value >= 1000)
          )`,
      [since]
    );
    coupons.risky = rc.rows.map((r) => ({ ...r, discount_value: parseFloat(r.discount_value) || 0 }));
    for (const c of coupons.risky) anomalies.push({ type: 'risky_coupon', code: c.code, discount_type: c.discount_type, discount_value: c.discount_value, created_by: c.created_by, created_by_name: c.created_by_name });
    const used = await query(
      `SELECT COALESCE(SUM(coupon_discount), 0) AS total FROM orders
        WHERE deleted_at IS NULL AND status NOT IN ('cancelled', 'refunded')
          AND ($1::timestamptz IS NULL OR placed_at > $1)`,
      [since]
    );
    coupons.discount_total = round2(parseFloat(used.rows[0].total) || 0);
  } catch { /* coupon columns may not exist yet */ }

  // Stock purchases far off normal: waste share, or a buying rate well above
  // the product's own 30-day average (price inflated / A-grade entered as C).
  const purchases: unknown[] = [];
  try {
    const pr = await query(
      `SELECT sp.id, sp.product_id, p.name_en AS product, sp.raw_weight, sp.purchase_price, sp.waste,
              (sp.grade_a + sp.grade_b + sp.grade_c) AS sellable, sp.created_by, u.full_name AS created_by_name,
              (SELECT AVG(x.purchase_price / NULLIF(x.grade_a + x.grade_b + x.grade_c, 0))
                 FROM stock_purchases x
                WHERE x.product_id = sp.product_id AND x.id <> sp.id
                  AND x.purchased_at < sp.purchased_at
                  AND x.purchased_at > sp.purchased_at - INTERVAL '30 days') AS avg_rate
         FROM stock_purchases sp
         JOIN products p ON p.id = sp.product_id
         LEFT JOIN users u ON u.id = sp.created_by
        WHERE ($1::timestamptz IS NULL OR sp.created_at > $1)`,
      [since]
    );
    for (const r of pr.rows) {
      const raw = parseFloat(r.raw_weight) || 0;
      const waste = parseFloat(r.waste) || 0;
      const sellable = parseFloat(r.sellable) || 0;
      const price = parseFloat(r.purchase_price) || 0;
      const rate = sellable > 0 ? price / sellable : 0;
      const avg = parseFloat(r.avg_rate) || 0;
      const base = { purchase_id: r.id, product: r.product, created_by: r.created_by, created_by_name: r.created_by_name };
      if (raw > 0 && (waste / raw) * 100 > PURCHASE_WASTE_ALERT_PCT) {
        const a = { type: 'purchase_waste_high', ...base, waste_pct: round2((waste / raw) * 100) };
        purchases.push(a); anomalies.push(a);
      }
      if (avg > 0 && rate > avg * (1 + PURCHASE_RATE_ALERT_PCT / 100)) {
        const a = { type: 'purchase_rate_high', ...base, rate_per_unit: round2(rate), avg_rate: round2(avg), above_pct: round2(((rate - avg) / avg) * 100) };
        purchases.push(a); anomalies.push(a);
      }
    }
  } catch { /* finance tables may not exist yet */ }

  // Physical counts that found less on the shelf than the system says.
  const stockCounts: { count: number; shortage_value: number; shortages: Record<string, unknown>[] } = { count: 0, shortage_value: 0, shortages: [] };
  if (await hasStockCounts()) {
    try {
      const sc = await query(
        `SELECT sc.id, p.name_en AS product, sc.quality, sc.expected_qty, sc.counted_qty, sc.variance, sc.variance_value,
                sc.counted_by, cu.full_name AS counted_by_name, au.full_name AS approved_by_name, sc.created_at
           FROM stock_counts sc
           LEFT JOIN products p ON p.id = sc.product_id
           LEFT JOIN users cu ON cu.id = sc.counted_by
           LEFT JOIN users au ON au.id = sc.approved_by
          WHERE ($1::timestamptz IS NULL OR sc.created_at > $1)
          ORDER BY sc.created_at DESC`,
        [since]
      );
      stockCounts.count = sc.rows.length;
      for (const r of sc.rows) {
        const v = parseFloat(r.variance_value) || 0;
        if (v < 0) stockCounts.shortage_value = round2(stockCounts.shortage_value - v);
        if (v <= -STOCK_COUNT_ALERT_VALUE) {
          const a = { type: 'stock_count_shortage', product: r.product, quality: r.quality, expected: parseFloat(r.expected_qty), counted: parseFloat(r.counted_qty), value: round2(-v), counted_by_name: r.counted_by_name, approved_by_name: r.approved_by_name };
          stockCounts.shortages.push(a); anomalies.push(a);
        }
      }
    } catch { /* ignore */ }
  }

  // Orders cancelled on the road whose goods are still not back after a day.
  const goodsNotBack: Record<string, unknown>[] = [];
  if (await hasOrderStatusHistory()) {
    const g = await query(
      `SELECT o.order_number, o.total_amount, o.goods_due_since, u.full_name AS rider
         FROM orders o LEFT JOIN riders r ON r.id = o.goods_due_rider_id LEFT JOIN users u ON u.id = r.user_id
        WHERE o.deleted_at IS NULL AND o.goods_due_outcome IS NULL AND o.goods_due_since < NOW() - INTERVAL '24 hours'
        ORDER BY o.goods_due_since`
    );
    for (const r of g.rows) {
      const a = { type: 'goods_not_back', order_number: r.order_number, rider: r.rider, value: parseFloat(r.total_amount) || 0, since: r.goods_due_since };
      goodsNotBack.push(a); anomalies.push(a);
    }
  }

  // Cash each admin took in since the last run (rider hand-overs, OCP
  // settlements, office "Payment received"). The owner compares this with
  // what actually reached him — no other report shows who holds cash.
  const cashByAdmin: unknown[] = [];
  try {
    const officeCash = (await hasOrderCashReceivedColumn())
      ? `UNION ALL
         SELECT o.cash_received_by AS admin_id, 'office' AS source, o.paid_amount AS amount
           FROM orders o
          WHERE o.cash_received_by IS NOT NULL AND o.deleted_at IS NULL
            AND ($1::timestamptz IS NULL OR o.cash_received_at > $1)`
      : '';
    const cb = await query(
      `SELECT x.admin_id, u.full_name AS admin_name,
              COALESCE(SUM(x.amount) FILTER (WHERE x.source = 'rider'), 0) AS rider_cash,
              COALESCE(SUM(x.amount) FILTER (WHERE x.source = 'ocp'), 0) AS ocp_cash,
              COALESCE(SUM(x.amount) FILTER (WHERE x.source = 'office'), 0) AS office_cash,
              COALESCE(SUM(x.amount), 0) AS total
         FROM (
           SELECT s.received_by AS admin_id, 'rider' AS source, s.amount
             FROM rider_cash_settlements s
            WHERE s.received_by IS NOT NULL AND ($1::timestamptz IS NULL OR s.received_at > $1)
           UNION ALL
           SELECT s.received_by AS admin_id, 'ocp' AS source, s.amount
             FROM ocp_settlements s
            WHERE s.status = 'received' AND s.received_by IS NOT NULL AND ($1::timestamptz IS NULL OR s.received_at > $1)
           ${officeCash}
         ) x
         LEFT JOIN users u ON u.id = x.admin_id
        GROUP BY x.admin_id, u.full_name
        ORDER BY total DESC`,
      [since]
    );
    for (const r of cb.rows) {
      cashByAdmin.push({
        admin_id: r.admin_id, admin_name: r.admin_name,
        rider_cash: round2(parseFloat(r.rider_cash) || 0), ocp_cash: round2(parseFloat(r.ocp_cash) || 0),
        office_cash: round2(parseFloat(r.office_cash) || 0), total: round2(parseFloat(r.total) || 0),
      });
    }
  } catch { /* settlement tables may not exist yet */ }

  // Rider hand-ins the office counted differently (or rejected) since the last
  // run, and settlements whose delivery lines do not add up to the cash booked.
  const riderCash: { differences: Record<string, unknown>[]; mismatches: Record<string, unknown>[] } = { differences: [], mismatches: [] };
  if (await hasRiderCashHandIns()) {
    try {
      const d = await query(
        `SELECT h.rider_id, ru.full_name AS rider, au.full_name AS admin, h.status,
                h.declared_amount AS declared, COALESCE(s.amount, 0) AS received, h.decision_note AS note, h.decided_at
           FROM rider_cash_hand_ins h
           JOIN riders r ON r.id = h.rider_id
           JOIN users ru ON ru.id = r.user_id
           LEFT JOIN users au ON au.id = h.decided_by
           LEFT JOIN rider_cash_settlements s ON s.id = h.settlement_id
          WHERE h.status IN ('received', 'rejected') AND COALESCE(s.amount, 0) <> h.declared_amount
            AND ($1::timestamptz IS NULL OR h.decided_at > $1)
          ORDER BY h.decided_at`,
        [since]
      );
      for (const r of d.rows) {
        const declared = parseFloat(r.declared) || 0;
        const received = parseFloat(r.received) || 0;
        const a = {
          type: 'rider_cash_difference', rider_id: r.rider_id, rider: r.rider, received_by_name: r.admin, status: r.status,
          declared, received, difference: round2(received - declared), note: r.note, decided_at: r.decided_at,
        };
        riderCash.differences.push(a);
        anomalies.push(a);
      }
      const m = await query(
        `SELECT s.id, ru.full_name AS rider, s.amount, x.lines
           FROM rider_cash_settlements s
           JOIN riders r ON r.id = s.rider_id
           JOIN users ru ON ru.id = r.user_id
           CROSS JOIN LATERAL (
             SELECT COALESCE((SELECT SUM(amount) FROM rider_cash_settlement_orders WHERE settlement_id = s.id), 0)
                  + COALESCE((SELECT SUM(amount) FROM rider_cash_settlement_atta WHERE settlement_id = s.id), 0) AS lines
           ) x
          WHERE s.status = 'received' AND ABS(s.amount - x.lines) >= 0.01`
      );
      for (const r of m.rows) {
        const a = { type: 'rider_settlement_mismatch', settlement_id: r.id, rider: r.rider, received: parseFloat(r.amount) || 0, lines: parseFloat(r.lines) || 0 };
        riderCash.mismatches.push(a);
        anomalies.push(a);
      }
    } catch (eCaught: unknown) {
      logger.warn('reconciliation: rider cash skipped', { error: asCaughtError(eCaught)?.message });
    }
  }

  // ── 3) OCP CASH / SHORTAGES ────────────────────────────────────────────────
  const ocp: { overdue: { ocp_id: string; name: string; due: number; oldest: unknown }[]; open_shortages: number } = { overdue: [], open_shortages: 0 };
  if (await hasOcpTables()) {
    try {
      const overdue = await query<DbRow<{ id: string; name: string; due: string }>>(
        `SELECT o.id, o.name, COALESCE(SUM(od.paid_amount), 0) AS due, MIN(od.delivered_at) AS oldest
           FROM orders od JOIN order_collection_points o ON o.id = od.ocp_id
          WHERE od.deleted_at IS NULL AND od.paid_amount > 0 AND od.status = 'delivered'
            AND od.payment_method = 'cash_on_delivery' AND od.payment_status = 'completed'
            -- Only cash the OFFICE HAS CONFIRMED counts as settled. A settlement the
            -- OCP merely sent (still pending) — or one that was rejected — used to
            -- silence this alert for ever, although the money had not arrived.
            AND NOT EXISTS (SELECT 1 FROM ocp_settlement_orders so
                              JOIN ocp_settlements st ON st.id = so.settlement_id
                             WHERE so.order_id = od.id AND st.status = 'received')
            AND od.delivered_at < NOW() - ($1 || ' days')::interval
          GROUP BY o.id, o.name HAVING COALESCE(SUM(od.paid_amount), 0) > 0`,
        [String(OCP_CASH_OVERDUE_DAYS)]
      );
      ocp.overdue = overdue.rows.map((r) => ({ ocp_id: r.id, name: r.name, due: round2(parseFloat(r.due) || 0), oldest: r.oldest }));
      for (const o of ocp.overdue) anomalies.push({ type: 'ocp_cash_overdue', ...o });
      const sh = await query(`SELECT COUNT(*)::int AS c FROM ocp_stock_shortages WHERE status = 'open'`);
      ocp.open_shortages = Number(sh.rows[0].c) || 0;
      if (ocp.open_shortages > 0) anomalies.push({ type: 'ocp_open_shortages', count: ocp.open_shortages });
    } catch { /* ignore */ }
  }

  // ── 4) DATABASE RULES (migration 63) ───────────────────────────────────────
  // The database refuses negative stock, totals that do not add up and paid >
  // total — but a rule is only switched on when no old row breaks it. A rule
  // that is still off is reported here with the number of rows in its way.
  const integrity: unknown[] = [];
  try {
    const adds = `ABS(total_amount - GREATEST(0, COALESCE(subtotal, 0) + COALESCE(delivery_charge, 0) + COALESCE(tax_amount, 0)
                    - COALESCE(discount_amount, 0) - COALESCE(coupon_discount, 0))) > 0.05`;
    const rules: [string, string][] = [
      ['products_stock_nonnegative', `SELECT COUNT(*)::int AS c FROM products WHERE stock_quantity < 0 OR COALESCE(stock_quantity_b, 0) < 0 OR COALESCE(stock_quantity_c, 0) < 0`],
      ['orders_total_adds_up', `SELECT COUNT(*)::int AS c FROM orders WHERE ${adds}`],
      ['orders_paid_within_total', `SELECT COUNT(*)::int AS c FROM orders WHERE COALESCE(paid_amount, 0) > total_amount + 0.05`],
    ];
    const on = await query<DbRow>(`SELECT conname FROM pg_constraint WHERE conname = ANY($1::text[])`, [rules.map((r) => r[0])]);
    const active = new Set(on.rows.map((r) => r.conname));
    for (const [rule, countSql] of rules) {
      if (active.has(rule)) continue;
      const c = await query(countSql);
      const entry = { type: 'integrity_rule_off', rule, breaking_rows: Number(c.rows[0].c) || 0 };
      integrity.push(entry);
      anomalies.push(entry);
    }
  } catch { /* catalog not readable — skip */ }

  const summary = {
    window_from: windowFrom,
    stock_drift: anomalies.filter((a) => a.type === 'stock_drift'),
    refunds,
    waste,
    discounted_orders: discountedOrders,
    weight_bias: weightBias,
    coupons,
    purchases,
    stock_counts: stockCounts,
    cash_by_admin: cashByAdmin,
    rider_cash: riderCash,
    goods_not_back: goodsNotBack,
    ocp,
    integrity,
  };
  const anomalyCount = anomalies.length;

  const runRow = await query(
    `INSERT INTO reconciliation_runs (window_from, anomaly_count, summary, created_by)
     VALUES ($1, $2, $3, $4) RETURNING id, run_at`,
    [windowFrom, anomalyCount, JSON.stringify(summary), opts.createdBy ?? null]
  );
  const runId = runRow.rows[0].id;

  // Owner alert — only when something doesn't add up (so it's signal, not noise).
  if (anomalyCount > 0) {
    emitToSuperAdmins('reconciliation:alert', { runId, anomalyCount });
    try {
      const supers = await query(
        `SELECT id FROM users WHERE role = 'super_admin' AND status = 'active' AND deleted_at IS NULL`
      );
      for (const s of supers.rows) {
        await query(
          `INSERT INTO notifications (user_id, type, title, message)
           VALUES ($1, 'reconciliation_alert', $2, $3)`,
          [s.id, 'Reconciliation: please review', `${anomalyCount} issue(s) found in the latest books check. Open the Reconciliation report.`]
        );
      }
    } catch (eCaught: unknown) {
      const e = asCaughtError(eCaught);
      logger.warn('reconciliation alert notify failed', { error: e?.message });
    }
  }

  logger.info('Reconciliation run complete', { runId, anomalyCount });
  return { ok: anomalyCount === 0, anomalyCount, summary, runId };
}
