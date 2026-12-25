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
  reference?: string | null;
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
  const reason = body.reason.replace(/\.+$/, '');

  const info = await query(
    `SELECT ru.full_name AS rider_name, t.id AS task_id, t.order_id, t.atta_request_id,
            COALESCE(o.order_number, ar.request_number) AS reference
       FROM riders r
       JOIN users ru ON ru.id = r.user_id
       LEFT JOIN rider_tasks t ON t.id = $2 AND t.rider_id = r.id
       LEFT JOIN orders o ON o.id = t.order_id
       LEFT JOIN atta_requests ar ON ar.id = t.atta_request_id
      WHERE r.id = $1`,
    [riderId, taskId]
  );
  const row = info.rows[0] || {};
  const reference: string | null = row.reference || body.reference || null;
  const savedLabel = savedAtLabel(body.saved_at);
  const cashText = cash ? ` Cash the rider says he collected: Rs ${cash}.` : '';

  const recorded = await withTransaction(async (client) => {
    // One record per entry, also when two sends arrive together.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rider_sync_issue:${userId}:${body.entry_id}`]);
    const seen = await client.query(
      `SELECT 1 FROM audit_logs WHERE resource = 'rider_sync_issue' AND resource_id = $1 AND admin_id = $2 LIMIT 1`,
      [body.entry_id, userId]
    );
    if (seen.rows.length > 0) return false;
    await client.query(
      `INSERT INTO audit_logs (action, admin_id, admin_email, resource, resource_id, new_data, ip_address, user_agent, status, error_message)
       VALUES ($1, $2, $3, 'rider_sync_issue', $4, $5, $6, $7, 'failed', $8)`,
      [
        `Rider ${what} not accepted`,
        userId,
        row.rider_name || null,
        body.entry_id,
        JSON.stringify({
          rider_id: riderId, task_id: taskId, order_id: row.order_id ?? null, atta_request_id: row.atta_request_id ?? null,
          reference, action: body.action, saved_at: body.saved_at ?? null, cash_amount: cash,
        }),
        req.ip || null,
        req.headers['user-agent'] || null,
        body.reason,
      ]
    );
    if (row.task_id) {
      await client.query(
        `UPDATE rider_tasks SET notes = CONCAT_WS(E'\\n', NULLIF(notes, ''), $2::text), updated_at = NOW() WHERE id = $1`,
        [row.task_id, `Not recorded: rider's ${what}${savedLabel ? ` of ${savedLabel}` : ''} — ${reason}.${cashText}`]
      );
    }
    return true;
  });

  if (!recorded) return successResponse(res, { alreadyDone: true }, 'This was already reported to the office');

  emitRiderEventToAdmins(riderId, 'rider:sync_issue', {
    entryId: body.entry_id,
    taskId,
    orderId: row.order_id || null,
    attaRequestId: row.atta_request_id || null,
    orderNumber: reference,
    riderId,
    riderName: row.rider_name || null,
    action: body.action,
    reason: body.reason,
    cashAmount: cash,
    message: `${row.rider_name || 'A rider'}: ${what}${reference ? ` of #${reference}` : ''} was not recorded — ${reason}.${cashText}`,
  });
  logger.warn('Rider entry refused by the server', { riderId, taskId, entryId: body.entry_id, action: body.action, reason: body.reason });
  return successResponse(res, { alreadyDone: false }, 'The office has been told', 201);
});
