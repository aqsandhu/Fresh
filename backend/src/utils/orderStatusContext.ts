// Who changes an order's status, and why — picked up by the database trigger
// that writes order_status_history (migration 81). Call it inside the
// transaction, before the UPDATE; it ends with the transaction.
import type { PoolClient } from 'pg';

export interface StatusContext {
  actorId?: string | null;
  actorRole: 'office' | 'rider' | 'customer' | 'ocp' | 'system';
  reasonCode?: string | null;
  reason?: string | null;
  approvedBy?: string | null;
  goodsReturned?: boolean | null;
}

export async function setStatusContext(client: Pick<PoolClient, 'query'>, c: StatusContext): Promise<void> {
  await client.query(`SELECT set_config('app.status_ctx', $1, TRUE)`, [
    JSON.stringify({
      actor_id: c.actorId ?? null,
      actor_role: c.actorRole,
      reason_code: c.reasonCode ?? null,
      reason: c.reason ? c.reason.slice(0, 500) : null,
      approved_by: c.approvedBy ?? null,
      goods_returned: c.goodsReturned ?? null,
    }),
  ]);
}
