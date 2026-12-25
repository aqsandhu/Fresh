// Corruption audit — status changes that skip the road (migration 81).
// Staff may pick any status directly, so what used to be stopped by forced
// steps is looked at here: orders marked delivered that never went out,
// "delivered" taken back, and goods that never came back from a rider.
import { query } from '../../../config/database';
import { hasOrderStatusHistory } from '../../../config/controlsSchema';
import { type AuditCtx, num, r0, rs, win, day, city } from '../evidenceKit';
import { strengthOf } from '../scoring';

interface ChangeRow { order_number: string; total_amount: string; actor_id: string; reason: string | null; cash_with: string | null; approved_by: string | null; d: string }
interface GoodsRow { order_number: string; total_amount: string; rider_id: string; outcome: string | null; d: string }

function group<T>(rows: T[], key: (x: T) => string | null): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of rows) {
    const k = key(x);
    if (k) (m.get(k) || m.set(k, []).get(k)!).push(x);
  }
  return m;
}
const worth = (rows: { total_amount: string }[]): number => rows.reduce((a, x) => a + num(x.total_amount), 0);

export async function orderStatusJumps(ctx: AuditCtx): Promise<void> {
  const { P, safe, tok, signal, isAdmin, isOwner } = ctx;

  await safe('order status changes', async () => {
    if (!(await hasOrderStatusHistory())) return;
    const r = await query<ChangeRow & { from_status: string; to_status: string }>(
      `SELECT o.order_number, o.total_amount, h.actor_id, h.reason, h.cash_with, h.approved_by, h.from_status, h.to_status, ${day('h.created_at')} AS d
         FROM order_status_history h JOIN orders o ON o.id = h.order_id
        WHERE h.actor_role = 'office' AND h.actor_id IS NOT NULL
          AND ((h.to_status = 'delivered' AND h.from_status IN ('pending', 'confirmed', 'preparing', 'ready_for_pickup'))
               OR h.from_status = 'delivered')
          AND ${win('h.created_at')} AND ${city('o.city_id')}
        ORDER BY o.total_amount DESC`,
      P
    );
    for (const [adminId, rows] of group(r.rows.filter((x) => x.to_status === 'delivered'), (x) => x.actor_id)) {
      if (!isAdmin(adminId) || isOwner(adminId)) continue;
      const value = worth(rows);
      signal({
        code: 'delivered_without_sending_out', title: 'Marks orders delivered that never went out with a rider', category: 'cash', subject: `admin:${adminId}`,
        strength: strengthOf({ value, n: rows.length, minN: 3, weak: 3000, moderate: 15000, strong: 50000, moderateIf: rows.length >= 8, strongIf: false }),
        amount: value, n: rows.length,
        facts: { orders: rows.length, value: r0(value), cash_with_this_admin: rows.filter((x) => x.cash_with === 'office').length },
        examples: rows.map((x) => `${x.d} order #${x.order_number} (${rs(num(x.total_amount))}): ${x.reason || 'no reason'}`),
        innocent: ['Customers who collect from the shop.', 'The office delivered it itself — the cash is on their own list.'],
      });
    }
    for (const [adminId, rows] of group(r.rows.filter((x) => x.from_status === 'delivered'), (x) => x.actor_id)) {
      if (!isAdmin(adminId) || isOwner(adminId)) continue;
      const value = worth(rows);
      signal({
        code: 'delivered_taken_back', title: 'Takes back "delivered" on orders, which removes booked cash', category: 'cash', subject: `admin:${adminId}`,
        strength: strengthOf({ value, n: rows.length, minN: 2, weak: 2000, moderate: 10000, strong: 30000, moderateIf: rows.length >= 4, strongIf: false }),
        amount: value, n: rows.length,
        facts: { orders: rows.length, value: r0(value), co_approved: rows.filter((x) => x.approved_by).length },
        examples: rows.map((x) => `${x.d} order #${x.order_number} (${rs(num(x.total_amount))}): ${x.reason || 'no reason'}${x.approved_by ? `, co-approved by ${tok('admin', x.approved_by)}` : ''}`),
        innocent: ['Wrong clicks in a busy hour.'],
      });
    }

    const g = await query<GoodsRow>(
      `SELECT o.order_number, o.total_amount, o.goods_due_rider_id AS rider_id, o.goods_due_outcome AS outcome, ${day('o.goods_due_since')} AS d
         FROM orders o
        WHERE o.goods_due_rider_id IS NOT NULL AND o.deleted_at IS NULL
          AND (o.goods_due_outcome = 'missing' OR (o.goods_due_outcome IS NULL AND o.goods_due_since < NOW() - INTERVAL '24 hours'))
          AND ${win('o.goods_due_since')} AND ${city('o.city_id')}
        ORDER BY o.total_amount DESC`,
      P
    );
    for (const [riderId, rows] of group(g.rows, (x) => x.rider_id)) {
      const value = worth(rows);
      signal({
        code: 'goods_not_brought_back', title: 'Goods of cancelled orders did not come back', category: 'stock', subject: `rider:${riderId}`,
        strength: strengthOf({ value, n: rows.length, minN: 1, weak: 500, moderate: 4000, strong: 1e12, moderateIf: rows.length >= 3, strongIf: false }),
        amount: value, n: rows.length,
        facts: { orders: rows.length, value: r0(value), written_off: rows.filter((x) => x.outcome === 'missing').length },
        examples: rows.map((x) => `${x.d} order #${x.order_number} (${rs(num(x.total_amount))}) — ${x.outcome === 'missing' ? 'written off' : 'still open'}`),
        innocent: ['The goods are back but nobody confirmed it.'],
      });
    }
  });
}
