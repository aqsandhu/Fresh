// ============================================================================
// A rider on duty whose phone went silent.
//
// The app ends the duty itself when location is switched off, but Android can
// kill it first (changing the permission does exactly that) and then nothing
// tells the office: he stayed "on duty" and kept getting orders. The app sends
// a position every 2 minutes while on duty; after 20 minutes of silence the
// server ends the duty, tells the rider and tells the office.
// Riders on an older app (no heartbeat promised) are left alone.
// ============================================================================
import { query } from '../config/database';
import { hasOrderStatusHistory } from '../config/controlsSchema';
import { emitRiderEventToAdmins, emitToUser } from '../config/socket';
import { sendExpoPushToUsers } from './expoPush';
import logger from './logger';

export const SILENT_AFTER_MIN = 20;

export async function endDutyOfSilentRiders(): Promise<number> {
  if (!(await hasOrderStatusHistory())) return 0; // same migration (81)
  const r = await query(
    `UPDATE riders r
        SET status = 'offline', location_heartbeat_since = NULL, updated_at = NOW()
       FROM users u
      WHERE u.id = r.user_id AND r.deleted_at IS NULL
        AND r.status IN ('available', 'busy')
        AND r.location_heartbeat_since IS NOT NULL
        AND GREATEST(r.location_heartbeat_since, r.location_updated_at) < NOW() - make_interval(mins => $1)
      RETURNING r.id, r.user_id, u.full_name,
        (SELECT COUNT(*)::int FROM rider_tasks t WHERE t.rider_id = r.id AND t.status IN ('assigned', 'in_progress')) AS active_tasks`,
    [SILENT_AFTER_MIN]
  );
  for (const x of r.rows) {
    const held = Number(x.active_tasks) || 0;
    logger.warn('Rider set off duty: phone silent', { riderId: x.id, activeTasks: held });
    emitRiderEventToAdmins(x.id, 'rider:status', { riderId: x.id, status: 'offline', activeTasks: held, reason: 'no_position' });
    if (held > 0) {
      emitRiderEventToAdmins(x.id, 'rider:location_lost', {
        riderId: x.id, riderName: x.full_name, reason: 'no_position', activeTasks: held,
        message: `${x.full_name || 'A rider'} is off duty with ${held} order(s) in hand — no position from the phone for ${SILENT_AFTER_MIN} minutes. Please call them.`,
      });
    }
    emitToUser(x.user_id, 'rider:status_changed', { status: 'offline', message: 'You are off duty: no location came from your phone.' });
    sendExpoPushToUsers([x.user_id], {
      title: 'You are off duty', body: 'No location came from your phone. Open the app, check location and go on duty again.',
      data: { type: 'off_duty' }, channelId: 'task-update',
    }).catch(() => {});
  }
  return r.rows.length;
}
