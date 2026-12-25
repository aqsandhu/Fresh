// ============================================================================
// The rider hands collected cash to the office — his side.
//
// He writes how much he handed in; it waits until the office has counted it
// (controllers/admin/riderCash.ts). One waiting hand-in per rider. client_ref is
// made on the phone, so a send repeated on a weak signal is the same hand-in.
// ============================================================================

import { Request, Response } from 'express';
import { query, withTransaction } from '../../config/database';
import { asyncHandler } from '../../middleware';
import { successResponse, notFoundResponse, errorResponse } from '../../utils/response';
import { asCaughtError } from '../../utils/caughtError';
import { hasRiderCashHandIns } from '../../config/riderSchema';
import { emitRiderEventToAdmins } from '../../config/socket';
import { cashSqlFlags, fromPaisa, openCashLines, owedPaisa, parseCashAmount, riderCashOverview, rsText, toPaisa } from '../../utils/riderCash';
import logger from '../../utils/logger';
import { httpError, resolveRiderId } from './shared';

const NOT_READY = 'Cash hand-in is being set up at the office. Please hand the cash in the usual way for now.';

/** GET /api/rider/cash-hand-ins — what he owes, what waits, and the history. */
export const getMyCash = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) return errorResponse(res, 'Authentication required', 401);
  const riderId = await resolveRiderId(req.user.id);
  if (!riderId) return notFoundResponse(res, 'Rider not found');
  return successResponse(res, await riderCashOverview(riderId), 'Cash hand-ins');
});

/**
 * POST /api/rider/cash-hand-ins   Body: { client_ref, amount, note? }
 * 201 = waiting for the office · 200 already_done = this very hand-in was sent before.
 */
export const createCashHandIn = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) return errorResponse(res, 'Authentication required', 401);
  const riderId = await resolveRiderId(req.user.id);
  if (!riderId) return notFoundResponse(res, 'Rider not found');
  if (!(await hasRiderCashHandIns())) return errorResponse(res, NOT_READY, 503);

  const clientRef = String(req.body?.client_ref || '');
  const amount = parseCashAmount(req.body?.amount);
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) || null : null;
  if (!/^[\w-]{8,80}$/.test(clientRef)) return errorResponse(res, 'client_ref is required', 400);
  if (amount === null) return errorResponse(res, 'Enter the amount in rupees.', 400);

  const flags = await cashSqlFlags();
  let out;
  try {
    out = await withTransaction(async (client) => {
      const rider = await client.query<{ city_id: string | null; name: string }>(
        `SELECT r.city_id, (SELECT full_name FROM users WHERE id = r.user_id) AS name
           FROM riders r WHERE r.id = $1 AND r.deleted_at IS NULL FOR UPDATE OF r`,
        [riderId]
      );
      if (rider.rows.length === 0) throw httpError('Rider not found', 404);

      const mine = await client.query<{ id: string; status: string; declared_amount: string; client_ref: string }>(
        `SELECT id, status, declared_amount, client_ref FROM rider_cash_hand_ins
          WHERE rider_id = $1 AND (client_ref = $2 OR status = 'waiting')`,
        [riderId, clientRef]
      );
      const same = mine.rows.find((h) => h.client_ref === clientRef);
      if (same) return { id: same.id, status: same.status, declared: Number(same.declared_amount), alreadyDone: true };
      if (mine.rows.length > 0) {
        throw httpError(`Your hand-in of ${rsText(Number(mine.rows[0].declared_amount))} is still waiting for the office. Cancel it first to send a new one.`, 409);
      }

      const owed = owedPaisa(await openCashLines(client, riderId, flags));
      if (owed <= 0) throw httpError('You have no cash to hand in.', 409);
      if (toPaisa(amount) > owed) {
        throw httpError(`You owe ${rsText(fromPaisa(owed))}. You cannot hand in more than that.`, 409);
      }
      const made = await client.query<{ id: string }>(
        `INSERT INTO rider_cash_hand_ins (rider_id, city_id, client_ref, declared_amount, owed_at_declare, note)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [riderId, rider.rows[0].city_id, clientRef, amount, fromPaisa(owed), note]
      );
      return { id: made.rows[0].id, status: 'waiting', declared: amount, alreadyDone: false, name: rider.rows[0].name, owed: fromPaisa(owed) };
    });
  } catch (caught: unknown) {
    const err = asCaughtError(caught);
    if (err?.http === 404) return notFoundResponse(res, err.message);
    if (err?.http === 409) return errorResponse(res, err.message, 409);
    throw caught;
  }

  const body = { id: out.id, status: out.status, declared: out.declared, already_done: out.alreadyDone };
  if (out.alreadyDone) return successResponse(res, body, 'This hand-in was already sent');

  emitRiderEventToAdmins(riderId, 'rider:cash_hand_in', {
    handInId: out.id, riderId, riderName: out.name, declared: out.declared, owed: out.owed, note,
    message: `${out.name || 'A rider'} says he handed in ${rsText(out.declared)}`,
  });
  logger.info('Rider cash hand-in declared', { handInId: out.id, riderId, declared: out.declared });
  return successResponse(res, body, 'Waiting for the office', 201);
});

/** POST /api/rider/cash-hand-ins/:id/cancel — only while it waits. */
export const cancelCashHandIn = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) return errorResponse(res, 'Authentication required', 401);
  const riderId = await resolveRiderId(req.user.id);
  if (!riderId) return notFoundResponse(res, 'Rider not found');
  if (!(await hasRiderCashHandIns())) return errorResponse(res, NOT_READY, 503);

  const { id } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return notFoundResponse(res, 'Cash hand-in not found');
  const done = await query(
    `UPDATE rider_cash_hand_ins SET status = 'cancelled', decided_by = $3, decided_at = NOW()
      WHERE id = $1 AND rider_id = $2 AND status = 'waiting' RETURNING id`,
    [id, riderId, req.user.id]
  );
  if (done.rows.length === 0) {
    const now = await query(`SELECT status FROM rider_cash_hand_ins WHERE id = $1 AND rider_id = $2`, [id, riderId]);
    if (now.rows.length === 0) return notFoundResponse(res, 'Cash hand-in not found');
    if (now.rows[0].status === 'cancelled') return successResponse(res, { id, status: 'cancelled' }, 'Hand-in cancelled');
    return errorResponse(res, `The office has already ${now.rows[0].status} this hand-in.`, 409);
  }
  emitRiderEventToAdmins(riderId, 'rider:cash_hand_in_closed', { riderId, handInId: id, status: 'cancelled' });
  return successResponse(res, { id, status: 'cancelled' }, 'Hand-in cancelled');
});
