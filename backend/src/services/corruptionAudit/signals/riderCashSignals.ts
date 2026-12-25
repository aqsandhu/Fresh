// Corruption audit — cash hand-ins where the rider's number and the office's number differ.
// One difference is a counting mistake. The same rider, or the same receiving
// admin, again and again is a pattern — and nobody but the two of them saw the cash.
import { query } from '../../../config/database';
import { hasRiderCashHandIns } from '../../../config/riderSchema';
import { type AuditCtx, num, r0, r2, pct, rs, win, day, city } from '../evidenceKit';
import { strengthOf } from '../scoring';

interface HandInRow {
  rider_id: string; admin_id: string | null; status: string; declared: string; received: string | null; d: string;
}

export async function riderCashDifferences(ctx: AuditCtx): Promise<void> {
  const { P, safe, tok, signal, isAdmin, isOwner, act } = ctx;

  await safe('rider cash hand-ins', async () => {
    if (!(await hasRiderCashHandIns())) return;
    const r = await query<HandInRow>(
      `SELECT h.rider_id, h.decided_by AS admin_id, h.status, h.declared_amount AS declared, s.amount AS received, ${day('h.decided_at')} AS d
         FROM rider_cash_hand_ins h
         JOIN riders rd ON rd.id = h.rider_id
         LEFT JOIN rider_cash_settlements s ON s.id = h.settlement_id
        WHERE h.status IN ('received', 'rejected') AND ${win('h.decided_at')} AND ${city('rd.city_id')}
        ORDER BY h.decided_at`,
      P
    );
    // Rejected ("no cash given") = the whole declared amount is disputed.
    const gap = (x: HandInRow) => r2(num(x.received) - num(x.declared));
    const group = (key: (x: HandInRow) => string | null) => {
      const m = new Map<string, HandInRow[]>();
      for (const x of r.rows) {
        const k = key(x);
        if (k) (m.get(k) || m.set(k, []).get(k)!).push(x);
      }
      return m;
    };
    const describe = (rows: HandInRow[]) => {
      const off = rows.filter((x) => gap(x) !== 0);
      const short = off.filter((x) => gap(x) < 0);
      return {
        off,
        value: off.reduce((a, x) => a + Math.abs(gap(x)), 0),
        facts: {
          hand_ins: rows.length, with_a_difference: off.length, difference_share_pct: pct(off.length, rows.length),
          received_less_than_declared: short.length, short_value: r0(short.reduce((a, x) => a - gap(x), 0)),
          rejected_no_cash_given: off.filter((x) => x.status === 'rejected').length,
        },
      };
    };
    const line = (x: HandInRow, who: string) =>
      `${x.d} declared ${rs(num(x.declared))}, ${x.status === 'rejected' ? 'rejected as not given' : `received ${rs(num(x.received))}`} — ${who}`;

    for (const [riderId, rows] of group((x) => x.rider_id)) {
      const { off, value, facts } = describe(rows);
      act(`rider:${riderId}`, 'cash_hand_ins', rows.length);
      signal({
        code: 'rider_cash_differences', title: 'The cash they declare keeps differing from what the office counts', category: 'cash', subject: `rider:${riderId}`,
        strength: strengthOf({ value, n: off.length, minN: 2, weak: 200, moderate: 3000, strong: 1e12, moderateIf: off.length >= 3, strongIf: false }),
        amount: value, n: off.length, facts,
        examples: off.map((x) => line(x, `counted by ${tok('admin', x.admin_id)}`)),
        innocent: ['Counting mistakes with many small notes.', 'The receiving admin counted wrongly — compare with their other riders.'],
      });
    }
    for (const [adminId, rows] of group((x) => x.admin_id)) {
      if (!isAdmin(adminId) || isOwner(adminId)) continue;
      const { off, value, facts } = describe(rows);
      const riders = new Set(off.map((x) => x.rider_id)).size;
      signal({
        code: 'receives_less_than_riders_declare', title: 'Cash they receive from riders keeps differing from what the riders declare', category: 'cash', subject: `admin:${adminId}`,
        // Several riders disagreeing with one admin points at the admin.
        strength: strengthOf({ value, n: off.length, minN: 2, weak: 200, moderate: 3000, strong: 15000, moderateIf: off.length >= 3 && riders >= 2, strongIf: off.length >= 5 && riders >= 3 }),
        amount: value, n: off.length, facts: { ...facts, riders_involved: riders },
        examples: off.map((x) => line(x, `rider ${tok('rider', x.rider_id)}`)),
        innocent: ['One rider who counts badly explains most of it.', 'They take in most of the cash, so they also see most of the mistakes.'],
      });
    }
  });
}
