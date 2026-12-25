// ============================================================================
// ADMIN CONTROLLER — cash handed in by riders
//
// The rider writes in his app how much he handed in (a "hand-in", waiting).
// The admin counts it and enters how much was RECEIVED — with the password, as
// before — or rejects it when no cash was given. Rules:
//   • owed after = owed before − RECEIVED. What the rider declared never
//     changes the books; a difference is shown to both sides and recorded.
//   • less than owed → the rest stays owed, oldest delivery first
//     (utils/riderCash.ts).
//   • more than owed is refused: the extra belongs to the rider (or comes from
//     a delivery his phone has not sent yet) and goes back to him.
//   • one row lock per rider: two admins at the same moment can never book the
//     same cash twice, and each sees when the balance moved under them.
// ============================================================================

import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import type { PoolClient } from 'pg';
import { query, withTransaction, type DbRow } from '../../config/database';
import { asyncHandler } from '../../middleware';
import { successResponse, notFoundResponse, errorResponse } from '../../utils/response';
import { asCaughtError } from '../../utils/caughtError';
import logger from '../../utils/logger';
import { resolveCityScope, cityIdClause } from '../../utils/cityScope';
import { hasAttaCashColumns, hasRiderCashHandIns, hasRiderCashSettlementTables } from '../../config/riderSchema';
import {
  allocateOldestFirst, cashSqlFlags, fromPaisa, openCashLines, owedPaisa, parseCashAmount, riderCashOverview, rsText,
  toPaisa, writeSettlementLines,
} from '../../utils/riderCash';
import { sendExpoPushToUsers } from '../../utils/expoPush';
import { emitRiderEventToAdmins, emitToUser } from '../../config/socket';
import { riderInScope } from './riders.controller';

const NOT_READY = 'Rider cash settlement module is being set up. Please try again shortly.';
const NOT_MIGRATED = 'Partial cash and hand-ins need database migration 82 — run migrate:sql.';
const REF_RE = /^[\w-]{8,80}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ends the transaction with an answer for the admin. */
const refuse = (http: number, message: string) => Object.assign(new Error(message), { http });
const answerRefusal = (res: Response, caught: unknown) => {
  const err = asCaughtError(caught);
  if (err?.http === 404) return notFoundResponse(res, err.message);
  if (err?.http === 400 || err?.http === 403 || err?.http === 409) return errorResponse(res, err.message, err.http);
  // The database's own "one waiting" / "closed once" rules, as a last line of defence.
  if (err?.code === '23505') return errorResponse(res, 'This cash was just booked by someone else. Look at the balance again.', 409);
  throw caught;
};

const text = (v: unknown, max = 300): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

async function passwordIsRight(req: Request, password: string): Promise<boolean> {
  const u = await query('SELECT password_hash FROM users WHERE id = $1', [req.user?.id]);
  const hash = u.rows[0]?.password_hash;
  return Boolean(hash && (await bcrypt.compare(password, hash)));
}

interface HandInRow { id: string; status: string; declared_amount: string; decided_by_name: string | null }

/** The rider's row, locked: everything about his cash waits for this transaction. */
async function lockRider(client: PoolClient, riderId: string, adminUserId: string | undefined) {
  const r = await client.query<{ city_id: string | null; user_id: string; name: string }>(
    `SELECT r.city_id, r.user_id, (SELECT full_name FROM users WHERE id = r.user_id) AS name
       FROM riders r WHERE r.id = $1 AND r.deleted_at IS NULL FOR UPDATE OF r`,
    [riderId]
  );
  if (r.rows.length === 0) throw refuse(404, 'Rider not found');
  if (r.rows[0].user_id === adminUserId) throw refuse(403, 'You cannot confirm your own cash. Another admin has to count it.');
  return r.rows[0];
}

/** The hand-in the admin is looking at — it must still be waiting. */
async function waitingHandIn(client: PoolClient, riderId: string, handInId: string): Promise<HandInRow> {
  const r = await client.query<HandInRow>(
    `SELECT h.id, h.status, h.declared_amount, (SELECT full_name FROM users WHERE id = h.decided_by) AS decided_by_name
       FROM rider_cash_hand_ins h WHERE h.id = $1 AND h.rider_id = $2 FOR UPDATE OF h`,
    [handInId, riderId]
  );
  const h = r.rows[0];
  if (!h) throw refuse(404, 'Cash hand-in not found');
  const by = h.decided_by_name ? ` by ${h.decided_by_name}` : '';
  if (h.status === 'received') throw refuse(409, `This hand-in was already received${by}. Nothing was booked again.`);
  if (h.status === 'rejected') throw refuse(409, `This hand-in was already rejected${by}.`);
  if (h.status === 'cancelled') throw refuse(409, 'The rider cancelled this hand-in.');
  return h;
}

/** What the owner reads in Owner checks → Audit log. */
async function auditCash(client: PoolClient, req: Request, action: string, id: string, message: string, data: Record<string, unknown>) {
  await client.query(
    `INSERT INTO audit_logs (action, admin_id, admin_email, resource, resource_id, new_data, ip_address, user_agent, status, error_message)
     VALUES ($1, $2, $3, 'rider_cash', $4, $5, $6, $7, 'failed', $8)`,
    [action, req.user?.id ?? null, req.user?.full_name || null, id, JSON.stringify(data), req.ip || null, req.headers['user-agent'] || null, message]
  );
}

/** Live + push, so the rider knows even with the app closed. */
function tellRider(userId: string, event: string, title: string, message: string, data: Record<string, unknown>) {
  emitToUser(userId, event, { ...data, message });
  sendExpoPushToUsers([userId], { title, body: message, data: { type: 'rider_cash', ...data }, channelId: 'task-update' }).catch(() => {});
}

// ── Reading ─────────────────────────────────────────────────────────────────

/**
 * Hand-ins waiting for the office, in the admin's city.
 * GET /api/admin/riders/cash-hand-ins
 */
export const listWaitingCashHandIns = asyncHandler(async (req: Request, res: Response) => {
  const scope = await resolveCityScope(req);
  if (scope.forbidden || !(await hasRiderCashHandIns())) return successResponse(res, [], 'Cash hand-ins');
  const params: unknown[] = [];
  const cityPart = cityIdClause(scope, 'r', params, 1);
  const r = await query<DbRow<{ declared_amount: string }>>(
    `SELECT h.id, h.rider_id, u.full_name AS rider_name, u.phone AS rider_phone, sc.name AS city_name,
            h.declared_amount, h.note, h.created_at
       FROM rider_cash_hand_ins h
       JOIN riders r ON r.id = h.rider_id
       JOIN users u ON u.id = r.user_id
       LEFT JOIN service_cities sc ON sc.id = r.city_id
      WHERE h.status = 'waiting' AND r.deleted_at IS NULL${cityPart.sql}
      ORDER BY h.created_at
      LIMIT 200`,
    params
  );
  return successResponse(res, r.rows.map((x) => ({ ...x, declared_amount: Number(x.declared_amount) })), 'Cash hand-ins');
});

/**
 * One rider: what he owes, what waits, and every hand-over (declared / received / difference).
 * GET /api/admin/riders/:id/cash-hand-ins
 */
export const getRiderCash = asyncHandler(async (req: Request, res: Response) => {
  if (!(await riderInScope(req, req.params.id))) return notFoundResponse(res, 'Rider not found');
  return successResponse(res, await riderCashOverview(req.params.id), 'Rider cash');
});

/** GET /api/admin/riders/:id/cash-settlements — cash received only (older panels). */
export const listRiderCashSettlements = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  if (!(await riderInScope(req, id))) return notFoundResponse(res, 'Rider not found');
  if (!(await hasRiderCashSettlementTables())) return successResponse(res, [], 'Rider cash settlements');

  const attaReady = await hasAttaCashColumns();
  const result = await query<DbRow<{ amount: string }>>(
    `SELECT s.id, s.amount, s.status, s.note, s.received_at,
            u.full_name AS received_by_name,
            (SELECT COUNT(*)::int FROM rider_cash_settlement_orders so WHERE so.settlement_id = s.id) AS order_count,
            ${attaReady ? '(SELECT COUNT(*)::int FROM rider_cash_settlement_atta sa WHERE sa.settlement_id = s.id)' : '0'} AS atta_count
       FROM rider_cash_settlements s
       LEFT JOIN users u ON u.id = s.received_by
      WHERE s.rider_id = $1
      ORDER BY s.received_at DESC
      LIMIT 100`,
    [id]
  );

  return successResponse(
    res,
    result.rows.map((row) => ({
      ...row,
      amount: parseFloat(row.amount) || 0,
      order_count: Number(row.order_count) || 0,
      atta_count: Number(row.atta_count) || 0,
    })),
    'Rider cash settlements'
  );
});

// ── Receiving ───────────────────────────────────────────────────────────────

/**
 * Receive cash from a rider.
 * POST /api/admin/riders/:id/cash-settlements/receive
 * Body: { password, amount?, hand_in_id?, expected_owed?, request_id?, note? }
 *   amount         what was counted. Left out = everything that is owed (as before).
 *   hand_in_id     the rider's hand-in this confirms.
 *   expected_owed  the balance the admin saw; refused when it moved meanwhile.
 *   request_id     one per opened dialog: the same press twice is one receipt.
 */
export const receiveRiderCashSettlement = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const password = String(req.body?.password || '');
  const note = text(req.body?.note);
  const handInId: string | null = req.body?.hand_in_id ? String(req.body.hand_in_id) : null;
  const requestId: string | null = req.body?.request_id ? String(req.body.request_id) : null;
  const hasAmount = req.body?.amount !== undefined && req.body?.amount !== null && req.body?.amount !== '';
  const amount = hasAmount ? parseCashAmount(req.body.amount) : null;
  const expected = req.body?.expected_owed;
  const hasExpected = expected !== undefined && expected !== null && expected !== '';

  if (!(await hasRiderCashSettlementTables())) return errorResponse(res, NOT_READY, 503);
  if (!password) return errorResponse(res, 'Enter your password to confirm receipt.', 400);
  if (!(await riderInScope(req, id))) return notFoundResponse(res, 'Rider not found');
  if (hasAmount && amount === null) return errorResponse(res, 'Enter the amount you counted, in rupees.', 400);
  if (handInId && !UUID_RE.test(handInId)) return errorResponse(res, 'Cash hand-in not found', 404);
  if (handInId && amount === null) return errorResponse(res, 'Enter the amount you counted.', 400);
  // Part of the balance can be received twice in a row, so the server must know
  // which balance this admin was looking at.
  if (hasAmount && !hasExpected) return errorResponse(res, 'Open the rider again: the balance is needed with the amount.', 400);
  if (requestId && !REF_RE.test(requestId)) return errorResponse(res, 'Invalid request id', 400);
  if (!(await passwordIsRight(req, password))) return errorResponse(res, 'Incorrect password.', 400);

  const flags = await cashSqlFlags();
  if (!flags.partial && handInId) return errorResponse(res, NOT_MIGRATED, 503);

  let out;
  try {
    out = await withTransaction(async (client) => {
      const rider = await lockRider(client, id, req.user?.id);

      if (flags.partial && requestId) {
        const same = await client.query(
          `SELECT s.id, s.amount, s.received_at,
                  (SELECT COUNT(*)::int FROM rider_cash_settlement_orders so WHERE so.settlement_id = s.id) AS orders,
                  (SELECT COUNT(*)::int FROM rider_cash_settlement_atta sa WHERE sa.settlement_id = s.id) AS atta
             FROM rider_cash_settlements s WHERE s.rider_id = $1 AND s.request_id = $2`,
          [id, requestId]
        );
        if (same.rows.length > 0) {
          const s = same.rows[0];
          return { repeat: { id: s.id, amount: Number(s.amount), orders: s.orders, atta: s.atta, received_at: s.received_at, already_done: true } };
        }
      }

      const handIn = handInId ? await waitingHandIn(client, id, handInId) : null;
      if (!handIn && flags.partial) {
        const waiting = await client.query(`SELECT declared_amount FROM rider_cash_hand_ins WHERE rider_id = $1 AND status = 'waiting'`, [id]);
        if (waiting.rows.length > 0) {
          throw refuse(409, `The rider says he handed in ${rsText(Number(waiting.rows[0].declared_amount))}. Open that hand-in and receive or reject it.`);
        }
      }

      const lines = await openCashLines(client, id, flags);
      const owed = owedPaisa(lines);
      if (owed <= 0) throw refuse(400, 'No COD cash is due from this rider.');
      if (hasExpected && toPaisa(expected) !== owed) {
        throw refuse(409, `The balance changed while you were counting: the books now say ${rsText(fromPaisa(owed))}. Check it and confirm again.`);
      }
      const received = amount === null ? owed : toPaisa(amount);
      const declared = handIn ? toPaisa(handIn.declared_amount) : null;
      if (received > owed) {
        throw refuse(400, `The books say this rider owes ${rsText(fromPaisa(owed))}. Give the extra ${rsText(fromPaisa(received - owed))} back to him, or have him send his unsent deliveries first.`);
      }
      if (received !== owed && !flags.partial) throw refuse(409, NOT_MIGRATED);
      if ((received !== owed || (declared !== null && received !== declared)) && note.length < 3) {
        throw refuse(400, 'Write a note: the amount received is not the amount expected.');
      }

      const settled = await client.query<{ id: string; received_at: string }>(
        `INSERT INTO rider_cash_settlements (rider_id, city_id, amount, note, received_by${flags.partial ? ', owed_before, request_id' : ''})
         VALUES ($1, $2, $3, $4, $5${flags.partial ? ', $6, $7' : ''})
         RETURNING id, received_at`,
        [id, rider.city_id || null, fromPaisa(received), note || null, req.user?.id ?? null, ...(flags.partial ? [fromPaisa(owed), requestId] : [])]
      );
      const settlement = settled.rows[0];
      const allocated = allocateOldestFirst(lines, received);
      await writeSettlementLines(client, settlement.id, allocated, flags);

      const difference = declared === null ? null : received - declared;
      if (handIn) {
        await client.query(
          `UPDATE rider_cash_hand_ins SET status = 'received', settlement_id = $2, decided_by = $3, decided_at = NOW(), decision_note = $4 WHERE id = $1`,
          [handIn.id, settlement.id, req.user?.id ?? null, note || null]
        );
        if (difference) {
          await auditCash(client, req, 'Rider cash differs', settlement.id,
            `${rider.name} declared ${rsText(fromPaisa(declared ?? 0))}, office received ${rsText(fromPaisa(received))}`,
            {
              rider_id: id, rider: rider.name, declared: fromPaisa(declared ?? 0), received: fromPaisa(received),
              difference: fromPaisa(difference), owed_before: fromPaisa(owed), note,
            });
        }
      }

      return {
        rider,
        declared,
        difference,
        stillOwed: owed - received,
        body: {
          id: settlement.id,
          amount: fromPaisa(received),
          orders: allocated.filter((l) => l.kind === 'order').length,
          atta: allocated.filter((l) => l.kind === 'atta').length,
          received_at: settlement.received_at,
          declared: declared === null ? null : fromPaisa(declared),
          difference: difference === null ? null : fromPaisa(difference),
          still_owed: fromPaisa(owed - received),
        },
      };
    });
  } catch (caught: unknown) {
    return answerRefusal(res, caught);
  }
  if (out.repeat) return successResponse(res, out.repeat, 'This cash was already received');

  const { body, rider, difference, declared } = out;
  const left = body.still_owed > 0 ? ` You still owe ${rsText(body.still_owed)}.` : '';
  tellRider(
    rider.user_id,
    'rider:cash_received',
    difference ? 'Cash hand-over: amounts differ' : 'Cash received by office',
    difference
      ? `You declared ${rsText(fromPaisa(declared ?? 0))}, office received ${rsText(body.amount)}, difference ${rsText(Math.abs(fromPaisa(difference)))} ${difference < 0 ? 'less' : 'more'}.${left}`
      : `Office received ${rsText(body.amount)} cash from you.${left}`,
    { settlementId: body.id, handInId, amount: body.amount, declared: body.declared, difference: body.difference, stillOwed: body.still_owed, note: note || null }
  );
  emitRiderEventToAdmins(id, 'rider:cash_hand_in_closed', { riderId: id, handInId, status: 'received' });
  logger.info('Rider COD cash received', { settlementId: body.id, riderId: id, amount: body.amount, declared: body.declared, by: req.user?.id });
  return successResponse(res, body, 'Rider cash received');
});

/**
 * "No cash was given" — the rider's hand-in is closed, his balance is untouched.
 * POST /api/admin/riders/:id/cash-hand-ins/:handInId/reject   Body: { password, reason }
 */
export const rejectCashHandIn = asyncHandler(async (req: Request, res: Response) => {
  const { id, handInId } = req.params;
  const password = String(req.body?.password || '');
  const reason = text(req.body?.reason);
  if (!(await hasRiderCashHandIns())) return errorResponse(res, NOT_MIGRATED, 503);
  if (!password) return errorResponse(res, 'Enter your password to reject this hand-in.', 400);
  if (!(await riderInScope(req, id))) return notFoundResponse(res, 'Rider not found');
  if (!UUID_RE.test(handInId)) return notFoundResponse(res, 'Cash hand-in not found');
  if (reason.length < 3) return errorResponse(res, 'Write the reason — the rider will see it.', 400);
  if (!(await passwordIsRight(req, password))) return errorResponse(res, 'Incorrect password.', 400);

  let out;
  try {
    out = await withTransaction(async (client) => {
      const rider = await lockRider(client, id, req.user?.id);
      const handIn = await waitingHandIn(client, id, handInId);
      const declared = Number(handIn.declared_amount);
      await client.query(
        `UPDATE rider_cash_hand_ins SET status = 'rejected', decided_by = $2, decided_at = NOW(), decision_note = $3 WHERE id = $1`,
        [handInId, req.user?.id ?? null, reason]
      );
      await auditCash(client, req, 'Rider cash hand-in rejected', handInId,
        `${rider.name} declared ${rsText(declared)}, office says no cash was given`,
        { rider_id: id, rider: rider.name, declared, received: 0, note: reason });
      return { userId: rider.user_id, declared };
    });
  } catch (caught: unknown) {
    return answerRefusal(res, caught);
  }

  tellRider(out.userId, 'rider:cash_rejected', 'Cash hand-in rejected',
    `The office did not accept your hand-in of ${rsText(out.declared)}. Reason: ${reason}`,
    { handInId, declared: out.declared, reason });
  emitRiderEventToAdmins(id, 'rider:cash_hand_in_closed', { riderId: id, handInId, status: 'rejected' });
  logger.warn('Rider cash hand-in rejected', { handInId, riderId: id, declared: out.declared, by: req.user?.id });
  return successResponse(res, { id: handInId, status: 'rejected' }, 'Hand-in rejected');
});
