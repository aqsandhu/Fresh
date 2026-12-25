// ============================================================================
// AUDIT LOGGING MIDDLEWARE
// ============================================================================
// Logs all admin actions for compliance, security forensics, and accountability.
// Applied to all POST, PUT, PATCH, DELETE endpoints on admin routes.
//
// Logged fields:
//   - action:        The HTTP method + route pattern (e.g., "PUT /admin/orders/:id/status")
//   - adminId:       UUID of the admin performing the action
//   - adminEmail:    Email of the admin for human readability
//   - resource:      The resource being modified (e.g., "orders", "products")
//   - resourceId:    The specific resource ID (if applicable)
//   - oldData:       Previous state of the resource (if available)
//   - newData:       New state / request payload
//   - ip:            Client IP address
//   - userAgent:     Browser/client user agent
//   - timestamp:     ISO timestamp
//   - status:        'success' | 'failed'
//
// REQUIRED SQL:
/*
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  action VARCHAR(255) NOT NULL,
  admin_id UUID REFERENCES users(id),
  admin_email VARCHAR(255),
  resource VARCHAR(100) NOT NULL,
  resource_id VARCHAR(255),
  old_data JSONB,
  new_data JSONB,
  ip_address INET,
  user_agent TEXT,
  status VARCHAR(20) DEFAULT 'success',
  error_message TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),

  -- Indexes for common queries
  CONSTRAINT audit_logs_action_check CHECK (action <> '')
);

-- Indexes for fast filtering
CREATE INDEX idx_audit_logs_admin_id ON audit_logs(admin_id);
CREATE INDEX idx_audit_logs_resource ON audit_logs(resource);
CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX idx_audit_logs_action ON audit_logs(action);
*/
// ============================================================================

import net from 'net';
import { Request, Response, NextFunction } from 'express';
import { query } from '../config/database';
import logger from '../utils/logger';
import { reportJobFailure } from '../utils/jobAlerts';

/**
 * Audit log entry structure
 */
export interface AuditLogEntry {
  action: string;
  // NULL (not 'anonymous') when unauthenticated — admin_id is a UUID column
  // and the sentinel string used to fail the INSERT with 22P02.
  adminId: string | null;
  adminEmail?: string;
  resource: string;
  resourceId?: string;
  oldData?: unknown;
  newData?: unknown;
  // NULL (not 'system'/'unknown') when no IP is available — ip_address is INET.
  ip: string | null;
  userAgent?: string;
  timestamp: string;
  /** 'unknown' = the connection ended and no answer was ever given. */
  status: 'success' | 'failed' | 'unknown';
  errorMessage?: string;
}

/**
 * The record id in a path segment, in the one form ids are stored in. Postgres
 * also reads a uuid in capitals, percent-encoded, without hyphens or in braces,
 * so such a request changes the record — it must be logged under its real id.
 */
const recordId = (segment: string): string | undefined => {
  let s = segment;
  try {
    s = decodeURIComponent(segment);
  } catch {
    /* not encoded text */
  }
  s = s.trim().toLowerCase();
  if (/^\d+$/.test(s)) return s;
  const hex = s.replace(/^\{|\}$/g, '').replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/.test(hex)) return undefined;
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
};

/** An address INET accepts, or null: a wrong one would lose the whole entry. */
const cleanIp = (raw: unknown): string | null => {
  const ip = String(raw ?? '').split(',')[0].trim().split('%')[0];
  return net.isIP(ip) ? ip : null;
};

/**
 * Extract resource name and ID from request path
 * e.g., "/api/admin/orders/123/status" -> { resource: "orders", resourceId: "123" }
 */
const extractResourceInfo = (req: Request): { resource: string; resourceId?: string } => {
  // This middleware is mounted with router.use(), so it runs BEFORE the route
  // is matched: req.route and req.params are still empty and req.path is
  // relative to the router ("/products/<uuid>", "/expenses"). The old code
  // read "the segment after admin" and the route params, so every row was
  // stored with resource = "unknown" (or the record's own id), no
  // resource_id and — because the table lookup keys on the resource — never
  // an old value. Parse the path itself instead.
  const path: string = String(req.path || req.route?.path || '');
  const segments: string[] = path.split('/').filter(Boolean);
  const isId = (seg: string) => recordId(seg) !== undefined;

  const adminIndex = segments.indexOf('admin');
  const named = (adminIndex === -1 ? segments : segments.slice(adminIndex + 1))
    .filter((seg) => seg !== 'api' && !seg.startsWith(':'));
  const names = named.filter((seg) => !isId(seg));
  // /admin/roles/users/<id> is a staff account, not a role.
  const resource = (names[0] === 'roles' && names[1] === 'users' ? 'users' : names[0]) || 'unknown';

  const paramValues = Object.values(req.params || {}).filter((v): v is string => typeof v === 'string');
  const resourceId = [...paramValues, ...segments].map(recordId).find((v) => v !== undefined);

  return { resource, resourceId };
};

/**
 * Build a human-readable action string from request
 */
const buildActionName = (req: Request): string => {
  const method = req.method;
  const path = req.route?.path || req.path || 'unknown';
  return `${method} ${path}`;
};

// Never stored. Compared with the letters and digits of the key only, so
// new_pin, newPin and new-pin are one name.
const SECRET_PARTS = [
  'password', 'passwd', 'token', 'secret', 'apikey', 'privatekey', 'authorization', 'cookie',
  'creditcard', 'cardnumber', 'cvv', 'cnic', 'bankaccount', 'otp', 'pinhash', 'codehash', 'verificationcode',
];
// "pin" inside a word would also hide e.g. "shipping_address", so PIN names are matched whole.
const SECRET_KEYS = new Set(['pin', 'newpin', 'oldpin', 'currentpin', 'confirmpin', 'pincode', 'iban', 'accountnumber']);
const isSecretKey = (key: string): boolean => {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SECRET_KEYS.has(k) || SECRET_PARTS.some((part) => k.includes(part));
};

/**
 * Text Postgres can store in jsonb. U+0000 and half of a two-part character
 * make the insert fail, and a request carrying one in ANY field was then
 * carried out but left no trace in the audit log.
 */
const storableText = (s: string): string =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/\u0000/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');

/** Deeper than any real form; thousands of levels would end the process or the insert. */
const MAX_DEPTH = 12;

/** A copy for the log: no passwords, PINs or codes, and nothing Postgres refuses. */
const sanitizeData = (data: unknown, depth = 0): unknown => {
  if (typeof data === 'string') return storableText(data);
  if (!data || typeof data !== 'object') return data;
  if (data instanceof Date) return Number.isNaN(data.getTime()) ? null : data.toISOString();
  if (depth >= MAX_DEPTH) return '[TOO DEEP]';
  if (Array.isArray(data)) return data.map((v) => sanitizeData(v, depth + 1));

  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      storableText(key),
      isSecretKey(key) ? '[REDACTED]' : sanitizeData(value, depth + 1),
    ])
  );
};

export const auditJson = (data: unknown): string | null => JSON.stringify(sanitizeData(data)) ?? null;

const INSERT_SQL = `INSERT INTO audit_logs
         (action, admin_id, admin_email, resource, resource_id,
          old_data, new_data, ip_address, user_agent, status, error_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`;

const cut = (s: string | undefined | null, max: number): string | null => (s ? storableText(s).slice(0, max) : null);

/** The same action, without the parts whose content could be what the database refused. */
const bareRow = (row: unknown[]): unknown[] =>
  row.map((v, i) => (i === 5 || i === 6 || i === 7 || i === 8 ? null : i === 10 ? 'Details could not be stored' : v));

const RETRY_AFTER_MS = [500, 3000];

/**
 * Write audit log entry to database. A failure never breaks the request it
 * describes, and never passes unnoticed: it is tried again, then without its
 * details, and if nothing can be stored the entry goes to the server log and
 * the super admins are told (at most every few hours).
 */
const writeAuditLog = async (entry: AuditLogEntry): Promise<void> => {
  const row: unknown[] = [
    cut(entry.action, 255) || 'unknown',
    entry.adminId,
    cut(entry.adminEmail, 255),
    cut(entry.resource, 100) || 'unknown',
    cut(entry.resourceId, 255),
    entry.oldData ? auditJson(entry.oldData) : null,
    entry.newData ? auditJson(entry.newData) : null,
    entry.ip,
    cut(entry.userAgent, 1000),
    entry.status,
    cut(entry.errorMessage, 2000),
  ];
  let failure: unknown;
  for (const wait of [0, ...RETRY_AFTER_MS]) {
    if (wait) await new Promise((r) => { setTimeout(r, wait).unref?.(); });
    try {
      await query(INSERT_SQL, row);
      return;
    } catch (err) {
      failure = err;
      // Class 22 / 23: the content is what the database refuses; waiting won't help.
      if (/^2[23]/.test(String((err as { code?: string })?.code ?? ''))) break;
    }
  }
  const stored = await query(INSERT_SQL, bareRow(row)).then(() => true, () => false);
  logger.error('Audit log entry could not be stored', {
    error: (failure as Error)?.message, storedWithoutDetails: stored,
    action: row[0], adminId: row[1], resourceId: row[4], old: row[5], new: row[6], status: row[9],
  });
  await reportJobFailure('audit_log', 'Audit log', failure, {
    title: 'A staff action was not recorded',
    message: `The record of "${row[0]}" by ${row[2] ?? 'an admin'} could not be saved${stored ? ' in full' : ''}. The action itself was carried out. If this repeats, have the server checked.`,
  });
};

/** What the staff member sent: known only after the form is read, so taken at the end. */
const sentData = (req: Request, before: unknown): unknown => {
  const filled = (v: unknown) => Boolean(v && typeof v === 'object' && Object.keys(v).length > 0);
  const body = filled(req.body) ? req.body : before;
  const grouped = req.files && !Array.isArray(req.files) ? Object.values(req.files).flat() : (req.files as Express.Multer.File[] | undefined) ?? [];
  const files = [...grouped, ...(req.file ? [req.file] : [])].map((f) => f.url || f.originalname);
  return files.length ? { ...(body as object | undefined), uploaded_files: files } : body;
};

/** Record name in the path → its table, for keeping the values from before the change. */
const OLD_VALUE_TABLES: Record<string, string> = {
  orders: 'orders',
  products: 'products',
  riders: 'riders',
  categories: 'categories',
  'atta-requests': 'atta_requests',
  cities: 'service_cities',
  articles: 'articles',
  coupons: 'coupons',
  restaurants: 'restaurants',
  workers: 'workers',
  shareholders: 'shareholders',
  baskets: 'baskets',
  'delivery-zones': 'delivery_zones',
  'service-areas': 'service_areas',
  complaints: 'complaints',
  reviews: 'reviews',
  tips: 'user_tips',
  ocp: 'order_collection_points',
  roles: 'admin_roles',
  users: 'users',
  // Customers are left out on purpose: deleting one must not keep a copy here.
};

/** Long enough for any handler still working after the connection was cut. */
const LOST_CONNECTION_MS = 60_000;

/**
 * Middleware factory that creates an audit logging middleware.
 *
 * Usage:
 *   router.use(auditLogger());  // Applies to all subsequent routes
 *
 * Or for specific routes:
 *   router.put('/orders/:id', auditLogger(), controller.updateOrder);
 *
 * @param options.optional - If true, don't require admin authentication (for public endpoints)
 */
export const auditLogger = (options?: { optional?: boolean }) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // Only audit mutating operations
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      return next();
    }

    // Skip if no authenticated user and not optional
    if (!req.user && !options?.optional) {
      return next();
    }

    // /admin/roles/* passes the admin router first and its own router after:
    // one action, one entry.
    const seen = req as Request & { auditStarted?: boolean };
    if (seen.auditStarted) return next();
    seen.auditStarted = true;

    // Capture request data before processing
    const action = buildActionName(req);
    const { resource, resourceId } = extractResourceInfo(req);
    const adminId = req.user?.id || null;
    const adminEmail = req.user?.full_name || req.user?.phone || 'unknown';
    const ip = cleanIp(req.ip || req.headers['x-forwarded-for']);
    const userAgent = req.headers['user-agent'];
    const bodyBefore = req.body;

    // The record as it is before the change (or before it is deleted).
    let oldData: unknown = null;
    const tableName = Object.prototype.hasOwnProperty.call(OLD_VALUE_TABLES, resource) ? OLD_VALUE_TABLES[resource] : undefined;
    if (resourceId && tableName) {
      try {
        oldData = (await query(`SELECT * FROM ${tableName} WHERE id = $1 LIMIT 1`, [resourceId])).rows[0] ?? null;
      } catch (fetchError) {
        // Non-fatal: continue without old data
        logger.warn('Could not read the old values for the audit log', { resource, resourceId, error: (fetchError as Error)?.message });
      }
    }

    let responseStatus: AuditLogEntry['status'] = 'success';
    let errorMessage: string | undefined;
    let written = false;

    const write = () => {
      if (written) return;
      written = true;
      if (responseStatus === 'success' && res.statusCode >= 400) {
        responseStatus = 'failed';
        errorMessage = `HTTP ${res.statusCode}`;
      }
      // Built inside the promise, so nothing in it can break the request.
      Promise.resolve()
        .then(() => writeAuditLog({
          action, adminId, adminEmail, resource, resourceId, oldData,
          newData: sentData(req, bodyBefore),
          ip, userAgent, timestamp: new Date().toISOString(), status: responseStatus, errorMessage,
        }))
        .catch((err) => logger.error('Audit log write failed', { error: (err as Error)?.message, action }));
    };

    // Capture response status by intercepting res.json
    const originalJson = res.json.bind(res);
    res.json = function (body: unknown) {
      // Check response for failure indicators
      const b = (body && typeof body === 'object' ? body : {}) as { success?: unknown; message?: unknown };
      if (body && (b.success === false || res.statusCode >= 400)) {
        responseStatus = 'failed';
        errorMessage = (typeof b.message === 'string' && b.message) || `HTTP ${res.statusCode}`;
      }
      const sent = originalJson(body);
      // The handler has answered. Not left to 'finish': that never comes when
      // the sender cut the connection, and the change was then not recorded.
      write();
      return sent;
    };

    res.on('finish', write);
    res.on('close', () => {
      if (written) return;
      setTimeout(() => {
        if (written) return;
        responseStatus = 'unknown';
        errorMessage = 'The connection was cut before an answer';
        write();
      }, LOST_CONNECTION_MS).unref?.();
    });

    next();
  };
};

/**
 * Manual audit log function for non-HTTP-triggered admin actions
 * (e.g., scheduled jobs, background processing that affects admin-managed resources)
 */
export const logAdminAction = async (params: {
  action: string;
  adminId: string;
  adminEmail?: string;
  resource: string;
  resourceId?: string;
  oldData?: unknown;
  newData?: unknown;
  ip?: string;
  status?: 'success' | 'failed';
  errorMessage?: string;
}): Promise<void> => {
  const entry: AuditLogEntry = {
    action: params.action,
    adminId: params.adminId,
    adminEmail: params.adminEmail,
    resource: params.resource,
    resourceId: params.resourceId,
    oldData: params.oldData,
    newData: params.newData,
    ip: cleanIp(params.ip),
    timestamp: new Date().toISOString(),
    status: params.status || 'success',
    errorMessage: params.errorMessage,
  };

  await writeAuditLog(entry);
};

export default auditLogger;
