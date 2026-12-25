// ============================================================================
// NOTIFICATION CONTROLLER - Customer notifications (website / mobile app)
// ============================================================================

import { Request, Response } from 'express';
import { query } from '../config/database';
import { asyncHandler } from '../middleware/errorHandler';
import { successResponse, errorResponse, notFoundResponse } from '../utils/response';

function mapNotification(row: Record<string, unknown>) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    orderId: row.order_id,
    isRead: row.is_read,
    readAt: row.read_at,
    actionUrl: row.action_url,
    createdAt: row.created_at,
  };
}

/**
 * POST /api/notifications/register
 */
export const registerPushToken = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    return errorResponse(res, 'Authentication required', 401);
  }

  const token = String(req.body?.token ?? '').trim();
  if (!token) {
    return errorResponse(res, 'Push token is required', 400);
  }
  // FCM/Expo tokens are well under 512 chars — reject junk rather than
  // letting the text[] column grow unbounded.
  if (token.length > 512) {
    return errorResponse(res, 'Invalid push token', 400);
  }

  // A session from before the last PIN change may not put its phone back on the
  // list (changing the PIN emptied it; the old access token lives on for some
  // minutes). The 401 makes the app renew the session: a signed-out phone is
  // refused there, the customer's own phone comes straight back.
  // Dedupe (NOT ANY) + cap at 10 tokens per user (keep the most recent): an
  // unbounded array turns every notification fan-out into an ever-growing
  // scan and invites storage abuse.
  const result = await query(
    `UPDATE users
        SET device_tokens = CASE
              WHEN device_tokens IS NULL THEN ARRAY[$2]::text[]
              WHEN $2 = ANY(device_tokens) THEN device_tokens
              ELSE (array_append(device_tokens, $2))[GREATEST(1, array_length(array_append(device_tokens, $2), 1) - 9):]
            END,
            updated_at = NOW()
      WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
        AND ($3::float8 IS NULL OR pin_set_at IS NULL
             OR pin_set_at < to_timestamp($3::float8) + INTERVAL '5 seconds')
      RETURNING id`,
    [req.user.id, token, req.user.iat ?? null]
  );

  if (result.rows.length === 0) {
    return errorResponse(res, 'User not found or inactive', 401);
  }

  // One phone = one customer. The same phone signed in as somebody else before
  // (family phone, second account) must not keep getting that person's order
  // messages.
  await query(
    `UPDATE users
        SET device_tokens = array_remove(device_tokens, $2)
      WHERE id <> $1 AND device_tokens @> ARRAY[$2]::text[]`,
    [req.user.id, token]
  );

  successResponse(res, { message: 'Push token registered' }, 'Push token registered');
});

/**
 * GET /api/notifications
 */
export const getNotifications = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    return errorResponse(res, 'Authentication required', 401);
  }

  const limit = Math.min(parseInt(String(req.query.limit || '50'), 10) || 50, 100);

  const result = await query(
    `SELECT id,
            -- "Rider at your door" rows are stored as call_request + action_type
            -- rider_arrived (enum-safe); the apps key their icon on rider_arrived.
            CASE WHEN action_type = 'rider_arrived' THEN 'rider_arrived' ELSE type::text END AS type,
            title, message, order_id, is_read, read_at, action_url, created_at
     FROM notifications
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [req.user.id, limit]
  );

  const unreadResult = await query(
    `SELECT COUNT(*)::int AS count
     FROM notifications
     WHERE user_id = $1 AND is_read = FALSE`,
    [req.user.id]
  );

  successResponse(res, {
    notifications: result.rows.map(mapNotification),
    unreadCount: unreadResult.rows[0]?.count ?? 0,
  });
});

/**
 * PATCH /api/notifications/:id/read
 */
export const markNotificationRead = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    return errorResponse(res, 'Authentication required', 401);
  }

  const { id } = req.params;
  const result = await query(
    `UPDATE notifications
     SET is_read = TRUE, read_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND user_id = $2
     RETURNING id, type, title, message, order_id, is_read, read_at, action_url, created_at`,
    [id, req.user.id]
  );

  if (result.rows.length === 0) {
    return notFoundResponse(res, 'Notification not found');
  }

  successResponse(res, { notification: mapNotification(result.rows[0]) }, 'Notification marked as read');
});

/**
 * PATCH /api/notifications/read-all
 */
export const markAllNotificationsRead = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    return errorResponse(res, 'Authentication required', 401);
  }

  await query(
    `UPDATE notifications
     SET is_read = TRUE, read_at = NOW(), updated_at = NOW()
     WHERE user_id = $1 AND is_read = FALSE`,
    [req.user.id]
  );

  successResponse(res, { ok: true }, 'All notifications marked as read');
});

/**
 * DELETE /api/notifications/:id
 */
export const deleteNotification = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    return errorResponse(res, 'Authentication required', 401);
  }

  const { id } = req.params;
  const result = await query(
    `DELETE FROM notifications
      WHERE id = $1 AND user_id = $2
      RETURNING id`,
    [id, req.user.id]
  );

  if (result.rows.length === 0) {
    return notFoundResponse(res, 'Notification not found');
  }

  successResponse(res, { message: 'Notification deleted' }, 'Notification deleted');
});
