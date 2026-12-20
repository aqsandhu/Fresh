// ============================================================================
// TWO-PERSON APPROVAL for high-value money/stock exits.
// A single admin must never be able to move large value out of the business
// alone (free goods, refunds, waste, conversions). For any action whose value
// is at/above the threshold, a SECOND active admin must co-sign with their own
// phone + password. Reused across stock, refunds, and manual-order discounts so
// the rule can't drift between features.
// ============================================================================

import { Request } from 'express';
import bcrypt from 'bcryptjs';
import { PoolClient } from 'pg';
import { normalizePhoneNumber } from './validators';
import { hasApprovalValueLog } from '../config/controlsSchema';
import { TODAY_SQL, localDate } from './businessTime';
import { query as autocommitQuery } from '../config/database';
import { QueuedForApproval, approvalReplayOf, enqueueApproval } from './approvalQueue';
import { resolveCityScope } from './cityScope';

/** Approval code from the approver's own phone: valid this long, this many wrong tries. */
export const APPROVAL_CODE_TTL_SECONDS = 180;
export const APPROVAL_CODE_MAX_ATTEMPTS = 5;
/**
 * Owner's decision (15 Nov 2026, Q7): a second admin approves ONLY with an
 * approval code made on their own device — never by typing their password on
 * someone else's screen. APPROVAL_PASSWORDS=on is an emergency switch only
 * (e.g. the approver's phone is lost); it is off unless set.
 */
const passwordsAllowed = (): boolean => process.env.APPROVAL_PASSWORDS === 'on';

/**
 * Does this 6-digit code match one of the approver's open codes?
 *
 * S3 (8 Dec 2026): the try is COUNTED BEFORE the code is compared, in one
 * atomic UPDATE (`attempts < max` is re-checked row by row under the row
 * lock). The old order — read the open codes, compare, then count a miss —
 * let guesses sent at the same moment all be compared while every one of them
 * still saw "0 tries used". The count runs OUTSIDE the caller's transaction so
 * the caller's rollback cannot wipe it. A match is marked used INSIDE the
 * caller's transaction (a failed action leaves the code unused).
 */
async function useApprovalCode(
  client: Pick<PoolClient, 'query'>,
  approverId: string,
  code: string,
  usedBy: string,
  usedFor: string
): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  let reserved: { rows: Array<{ id: string; code_hash: string }> };
  try {
    reserved = await autocommitQuery(
      `UPDATE approval_codes SET attempts = attempts + 1
        WHERE approver_id = $1 AND used_at IS NULL AND expires_at > NOW() AND attempts < $2
        RETURNING id, code_hash`,
      [approverId, APPROVAL_CODE_MAX_ATTEMPTS]
    );
  } catch (err) {
    if ((err as { code?: string }).code === '42P01') return false; // migration 66 not applied yet
    throw err;
  }
  for (const row of reserved.rows) {
    if (await bcrypt.compare(code, row.code_hash)) {
      const taken = await client.query(
        `UPDATE approval_codes SET used_at = NOW(), used_by = $2, used_for = $3
          WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING id`,
        [row.id, usedBy, usedFor.slice(0, 80)]
      );
      return (taken.rowCount ?? 0) > 0;
    }
  }
  return false;
}

/** Money value (Rs.) at/above which a second active admin must co-approve. */
export const APPROVAL_VALUE_THRESHOLD = Math.max(
  0,
  Number(process.env.APPROVAL_VALUE_THRESHOLD || process.env.STOCK_APPROVAL_VALUE_THRESHOLD || 5000)
);

interface ApproverRow {
  id: string;
  role: string;
  password_hash: string | null;
  city_id: string | null;
  can_decide: boolean;
}

/**
 * S2 (8 Dec 2026): may this admin approve THIS entry? The approvals page
 * already demanded both rules; the approval-code path checked neither, so two
 * junior staff (or another city's admin) could approve each other's
 * refunds / waste / conversions. Same rules as the approvals page now:
 *   - super admin: always;
 *   - otherwise the 'approvals.decide' permission, AND
 *   - the approver's city is the city the entry is made in (when the entry
 *     has one; a super admin working on "All cities" may be approved by any
 *     admin who holds approvals.decide).
 * Returns the reason to refuse, or null.
 */
async function approverRefusal(req: Request, approver: ApproverRow): Promise<string | null> {
  if (approver.role === 'super_admin') return null;
  if (!approver.can_decide) {
    return 'This admin is not allowed to approve entries. Ask your city admin (or the super admin) for the approval code.';
  }
  const scope = req.cityScope ?? (await resolveCityScope(req));
  if (scope.cityId && approver.city_id !== scope.cityId) {
    return 'This admin belongs to another city. Ask the admin of this city (or the super admin) for the approval code.';
  }
  return null;
}

/**
 * Verify a SECOND active admin (phone + approval code) who is NOT the acting
 * admin and who may approve this entry (approverRefusal). Returns the
 * approver's user id. Throws { http } on any failure. The code / password is
 * only compared — never logged or returned.
 */
export async function verifySecondApprover(
  client: Pick<PoolClient, 'query'>,
  req: Request,
  phone: string,
  password: string,
  usedFor = 'approval'
): Promise<string> {
  if (!req.user?.id) throw Object.assign(new Error('Please login again.'), { http: 401 });
  let normalizedPhone: string;
  try {
    normalizedPhone = normalizePhoneNumber(phone);
  } catch {
    throw Object.assign(new Error('Enter a valid approver phone number.'), { http: 400 });
  }
  // An approver is a live admin: active user, admin role AND an active
  // admins row (the same gate as every admin request — verifyAdminActive).
  const u = await client.query(
    `SELECT u.id, u.role, u.password_hash,
            COALESCE(r.city_id, (SELECT sc.id FROM service_cities sc WHERE LOWER(sc.name) = LOWER(r.city) LIMIT 1)) AS city_id,
            EXISTS (
              SELECT 1 FROM admin_role_permissions rp
                JOIN permissions p ON p.id = rp.permission_id
               WHERE rp.role_id = u.admin_role_id AND p.code = 'approvals.decide'
            ) AS can_decide
       FROM users u
       JOIN admins a ON a.user_id = u.id AND a.is_active IS TRUE
       LEFT JOIN admin_roles r ON r.id = u.admin_role_id
      WHERE u.phone = $1
        AND u.role IN ('admin', 'super_admin')
        AND u.status = 'active'
        AND u.deleted_at IS NULL
      LIMIT 1`,
    [normalizedPhone]
  );
  const approver = u.rows[0] as ApproverRow | undefined;
  if (approver && approver.id === req.user.id) {
    throw Object.assign(new Error('A different active admin must approve this action.'), { http: 400 });
  }
  // Checked BEFORE the code, so a code is never used up by someone who may not approve.
  if (approver) {
    const refusal = await approverRefusal(req, approver);
    if (refusal) throw Object.assign(new Error(refusal), { http: 400 });
  }
  // 1) An approval code the approver made on their own phone.
  if (approver && (await useApprovalCode(client, approver.id, password.trim(), req.user.id, usedFor))) {
    return approver.id;
  }
  // 2) Their password (unless the owner switched passwords off).
  if (passwordsAllowed() && approver?.password_hash && (await bcrypt.compare(password, approver.password_hash))) {
    return approver.id;
  }
  throw Object.assign(
    new Error(passwordsAllowed() ? 'Incorrect approver password or approval code.' : 'Incorrect or expired approval code. Ask the approver for a new one.'),
    { http: 400 }
  );
}

/**
 * Second-admin rule for value leaving the business (waste, conversion,
 * refund, discount, stock-count shortage).
 *
 * The threshold applies to the acting admin's whole Pakistan DAY of
 * un-approved value, not to one action: five Rs 4,900 wastes used to pass
 * with no second admin (Rs 24,500 out). Every value-out action is written to
 * approval_value_log inside the caller's transaction (so a failed action
 * leaves no row). Without migration 60 it falls back to per-action.
 *
 * Returns the approver id + timestamp, or {null,null} when no approval was
 * needed. Throws { http } when approval is required but missing/invalid.
 */
export async function approvalForValue(
  client: Pick<PoolClient, 'query'>,
  req: Request,
  value: number,
  opts: {
    threshold?: number; label?: string; kind?: string;
    /** Needs a second admin whatever the value (e.g. a salary increase — J8). */
    always?: boolean;
    /** Not money leaving today: kept out of the daily un-approved total. */
    noLog?: boolean;
  } = {}
): Promise<{ approvedBy: string | null; approvedAt: string | null }> {
  const threshold = opts.threshold ?? APPROVAL_VALUE_THRESHOLD;
  const replay = approvalReplayOf(req);
  const amount = Number.isFinite(value) && value > 0 ? value : 0;
  const adminId = req.user?.id ?? null;
  const logReady = adminId ? await hasApprovalValueLog() : false;

  let todayBefore = 0;
  if (logReady && amount > 0) {
    // One admin's value-out actions are counted one at a time (held until the
    // caller's transaction ends): read-then-write without it let 16 shortages
    // of Rs 4,900 sent at once pass as "0 + 4,900" each — Rs 49,000 with no
    // second admin (J9).
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('approval-day:' || $1::text))`, [adminId]);
    const r = await client.query(
      `SELECT COALESCE(SUM(value), 0) AS total
         FROM approval_value_log
        WHERE admin_id = $1 AND approved_by IS NULL
          AND ${localDate('created_at')} = ${TODAY_SQL}`,
      [adminId]
    );
    todayBefore = parseFloat(r?.rows?.[0]?.total) || 0;
  }

  const singleOver = amount >= threshold;
  const dayOver = amount > 0 && todayBefore + amount >= threshold;
  let result: { approvedBy: string | null; approvedAt: string | null } = { approvedBy: null, approvedAt: null };

  if (singleOver || dayOver || opts.always) {
    const phone = String(req.body?.approval_phone || req.body?.approvalPhone || '');
    const password = String(req.body?.approval_password || req.body?.approvalPassword || req.body?.password || '');
    if (replay) {
      // The city admin approved this entry from the approval queue (J1).
      return logValue({ approvedBy: replay.approvedBy, approvedAt: new Date().toISOString() });
    }
    if (!phone || !password) {
      // Staff with no approval code: the entry waits for the city admin
      // (owner's decision J1) instead of being refused. Nothing is applied.
      if (req.user?.role !== 'super_admin') {
        const label = String(opts.label || 'this action');
        const queued = await enqueueApproval(req, { kind: String(opts.kind || 'value'), label, value: amount });
        if (queued) {
          throw new QueuedForApproval(
            `Sent to the city admin for approval: ${label}${amount > 0 ? ` (Rs. ${Math.round(amount).toLocaleString('en-PK')})` : ''}. Nothing changes until it is approved.`,
            queued.id
          );
        }
      }
      if (opts.always && !singleOver && !dayOver) {
        throw Object.assign(new Error(`A second admin's approval is required for ${opts.label || 'this action'}.`), { http: 400 });
      }
      const limit = threshold.toLocaleString('en-PK');
      const msg = singleOver
        ? `A second admin's approval is required for ${opts.label || 'this action'} worth Rs. ${limit} or more.`
        : `A second admin's approval is required: your un-approved stock/money changes today would reach Rs. ${Math.round(todayBefore + amount).toLocaleString('en-PK')} (limit Rs. ${limit} per day).`;
      throw Object.assign(new Error(msg), { http: 400 });
    }
    const approvedBy = await verifySecondApprover(client, req, phone, password, String(opts.label || opts.kind || 'approval'));
    result = { approvedBy, approvedAt: new Date().toISOString() };
  }
  return logValue(result);

  async function logValue(out: { approvedBy: string | null; approvedAt: string | null }) {
    if (!logReady || amount <= 0 || opts.noLog) return out;
    await client.query(
      `INSERT INTO approval_value_log (admin_id, kind, value, approved_by) VALUES ($1, $2, $3, $4)`,
      [adminId, String(opts.kind || opts.label || 'value').slice(0, 40), Math.round(amount * 100) / 100, out.approvedBy]
    );
    return out;
  }
}
