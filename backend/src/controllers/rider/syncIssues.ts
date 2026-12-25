// ============================================================================
// A rider's saved entry the server refused.
//
// The rider app keeps pickups, deliveries (with their cash) and problem reports
// on the phone until the server confirms them. When the server refuses one for
// a real reason — the order was cancelled, given to another rider, closed by
// the office — the rider may still be holding the goods or the cash. The app
// reports it here, so the office knows too:
//   • one audit_logs row per entry (resource 'rider_sync_issue'), the record;
//   • a line in the task's notes, which the order / atta screens already show;
//   • a live alert to the city's admins.
// Only for a task that is or was this rider's own, under the server's own order
// number, and at most MOST_PER_DAY a day: the text comes from a phone. Anything
// else is answered as done, so the phone does not send it for ever.
// ============================================================================

import { Request, Response } from 'express';
import { query, withTransaction } from '../../config/database';
import { asyncHandler } from '../../middleware';
import { successResponse, notFoundResponse, errorResponse } from '../../utils/response';
import { emitRiderEventToAdmins } from '../../config/socket';
import { BUSINESS_TZ } from '../../utils/businessTime';
import logger from '../../utils/logger';
import { resolveRiderId } from './shared';

export type SyncIssueAction = 'pickup' | 'deliver' | 'fail' | 'proof';

interface SyncIssueBody {
  entry_id: string;
  action: SyncIssueAction;
  task_id?: string | null;
  reason: string;
  saved_at?: Date | string | null;
  cash_amount?: number | null;
}

const ACTION_LABEL: Record<SyncIssueAction, string> = {
  pickup: 'pickup',
  deliver: 'delivery',
  fail: 'problem report',
  proof: 'delivery photo',
};

/** Far more than a rider's whole day; each one is a line in the owner's log and an alert. */
const MOST_PER_DAY = 40;

/** One line of text the database can store (a refused insert would make the phone send it for ever). */
const oneLine = (s: string): string => s.replace(/[\p{Cc}\p{Cs}]+/gu, ' ').trim();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "25 Dec, 14:05" on Pakistan time; empty when the phone sent no usable time. */
function savedAtLabel(savedAt: SyncIssueBody['saved_at']): string {
  const d = savedAt ? new Date(savedAt) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', { timeZone: BUSINESS_TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

/**
 * Report an entry the server refused.
 * POST /api/rider/sync-issues
 * Sent again (lost answer) with the same entry_id → 200 alreadyDone, no second
 * record and no second alert.
 */
export const reportSyncIssue = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) return errorResponse(res, 'Authentication required', 401);
  const userId = req.user.id;
  const riderId = await resolveRiderId(userId);
  if (!riderId) return notFoundResponse(res, 'Rider not found');

  const body = req.body as SyncIssueBody;
  const taskId = body.task_id && UUID_RE.test(body.task_id) ? body.task_id : null;
  const cash = body.action === 'deliver' && Number(body.cash_amount) > 0 ? Number(body.cash_amount) : null;
  const what = ACTION_LABEL[body.action];
  const entryId = oneLine(body.entry_id);
  const fullReason = oneLine(body.reason) || 'Refused by the server';
  const reason = fullReason.replace(/\.+$/, '');

  // A task given to someone else keeps its row under the first rider, whose
  // report about it still counts.
  const info = taskId
    ? await query(
        `SELECT ru.full_name AS rider_name, t.id AS task_id, t.order_id, t.atta_request_id,
                COALESCE(o.order_number, ar.request_number) AS reference
           FROM rider_tasks t
           JOIN riders r ON r.id = t.rider_id
           JOIN users ru ON ru.id = r.user_id
           LEFT JOIN orders o ON o.id = t.order_id
           LEFT JOIN atta_requests ar ON ar.id = t.atta_request_id
          WHERE t.id = $2 AND t.rider_id = $1`,
        [riderId, taskId]
      )
    : { rows: [] };
  const row = info.rows[0];
  if (!row) {
    logger.warn("Rider entry about a task that was never this rider's — not recorded", { riderId, taskId, action: body.action });
    return successResponse(res, { alreadyDone: true, recorded: false }, 'Nothing to report for this task');
  }
  const reference: string | null = row.reference;
  const savedLabel = savedAtLabel(body.saved_at);
  const cashText = cash ? ` Cash the rider says he collected: Rs ${cash}.` : '';

  const outcome = await withTransaction(async (client): Promise<'repeat' | 'too many' | 'recorded'> => {
    // One record per entry, also when two sends arrive together; one lock per rider, for the count.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rider_sync_issue:${userId}`]);
    const seen = await client.query(
      `SELECT 1 FROM audit_logs WHERE resource = 'rider_sync_issue' AND resource_id = $1 AND admin_id = $2 LIMIT 1`,
      [entryId, userId]
    );
    if (seen.rows.length > 0) return 'repeat';
    const today = await client.query(
      `SELECT COUNT(*)::int AS n FROM audit_logs
        WHERE resource = 'rider_sync_issue' AND admin_id = $1 AND created_at > NOW() - INTERVAL '24 hours'`,
      [userId]
    );
    if (today.rows[0].n >= MOST_PER_DAY) return 'too many';
    await client.query(
      `INSERT INTO audit_logs (action, admin_id, admin_email, resource, resource_id, new_data, ip_address, user_agent, status, error_message)
       VALUES ($1, $2, $3, 'rider_sync_issue', $4, $5, $6, $7, 'failed', $8)`,
      [
        `Rider ${what} not accepted`,
        userId,
        row.rider_name || null,
        entryId,
        JSON.stringify({
          rider_id: riderId, task_id: row.task_id, order_id: row.order_id, atta_request_id: row.atta_request_id,
          reference, action: body.action, saved_at: body.saved_at ?? null, cash_amount: cash,
        }),
        req.ip || null,
        req.headers['user-agent'] || null,
        fullReason,
      ]
    );
    await client.query(
      `UPDATE rider_tasks SET notes = CONCAT_WS(E'\\n', NULLIF(notes, ''), $2::text), updated_at = NOW() WHERE id = $1`,
      [row.task_id, `Not recorded: rider's ${what}${savedLabel ? ` of ${savedLabel}` : ''} — ${reason}.${cashText}`]
    );
    return 'recorded';
  });

  if (outcome === 'repeat') return successResponse(res, { alreadyDone: true }, 'This was already reported to the office');
  if (outcome === 'too many') {
    logger.error('Rider reported more refused entries than a day can hold — not recorded', { riderId, taskId, entryId, action: body.action, reason, cash });
    return successResponse(res, { alreadyDone: true, recorded: false }, 'The office already has many reports from today');
  }

  emitRiderEventToAdmins(riderId, 'rider:sync_issue', {
    entryId,
    taskId,
    orderId: row.order_id,
    attaRequestId: row.atta_request_id,
    orderNumber: reference,
    riderId,
    riderName: row.rider_name || null,
    action: body.action,
    reason: fullReason,
    cashAmount: cash,
    message: `${row.rider_name || 'A rider'}: ${what}${reference ? ` of #${reference}` : ''} was not recorded — ${reason}.${cashText}`,
  });
  logger.warn('Rider entry refused by the server', { riderId, taskId, entryId, action: body.action, reason: fullReason });
  return successResponse(res, { alreadyDone: false }, 'The office has been told', 201);
});
