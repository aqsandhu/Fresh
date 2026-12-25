// ============================================================================
// WHAT A RECORD WAS BEFORE THE CHANGE — for the staff-action log.
//
// The log must show the old value beside the new one. Two ways:
//   • an address like /products/<id>…  → the row of that table (ROW_TABLES);
//   • everything else (settings, permissions of a role, a rider's rates, many
//     records at once) → a reader in READERS, one line per route.
// Field names are those of the request, so the panel can print "old → new".
//
// tests/unit/auditBefore.test.ts lists every office write route with what is
// kept for it: a new route fails there until someone decides.
// Reading never stops the change; a failed read goes to the server log, the
// owner's bell and the entry itself.
// ============================================================================

import { query } from '../config/database';
import logger from '../utils/logger';
import { reportJobFailure } from '../utils/jobAlerts';
import { recordId } from '../utils/routePath';
import { APP_WIDGET_KEYS } from '../utils/appWidget';
import { DELIVERY_SETTING_KEYS } from '../utils/deliverySettings';
import {
  ATTA_CHAKKI_ENABLED_KEY, BANNER_KEYS, BRAND_FAVICON_STORAGE_PATH_KEY, BRAND_FAVICON_URL_KEY,
  BRAND_LOGO_STORAGE_PATH_KEY, BRAND_LOGO_URL_KEY, HERO_IMAGE_STORAGE_PATH_KEY, HERO_IMAGE_URL_KEY, SERVICE_AREA_KEYS, WHATSAPP_ORDER_URL_KEY,
} from '../utils/siteSettings';

type Values = Record<string, unknown>;

interface Asked {
  /** The ids in the address, in order. */
  ids: string[];
  body: Values;
  cityId: string | null;
  userId: string | null;
}
type Read = (asked: Asked) => Promise<unknown>;

/** Record name in the address → its table. Customers are left out on purpose: deleting one must not keep a copy here. */
const ROW_TABLES: Record<string, string> = {
  orders: 'orders',
  products: 'products',
  categories: 'categories',
  'atta-requests': 'atta_requests',
  cities: 'service_cities',
  articles: 'articles',
  coupons: 'coupons',
  restaurants: 'restaurants',
  workers: 'workers',
  shareholders: 'shareholders',
  'delivery-zones': 'delivery_zones',
  'service-areas': 'service_areas',
  complaints: 'complaints',
  reviews: 'reviews',
  tips: 'user_tips',
  ocp: 'order_collection_points',
  approvals: 'approval_requests',
  'purchase-requests': 'purchase_requests',
};

const rows = async (sql: string, params: unknown[]): Promise<Values[]> => (await query(sql, params)).rows;
const first = async (sql: string, params: unknown[]): Promise<Values | null> => (await rows(sql, params))[0] ?? null;
const rowOf = (table: string): Read => ({ ids }) => first(`SELECT * FROM ${table} WHERE id = $1 LIMIT 1`, [ids[0]]);
/** All of them (the request itself is at most 1 MB): a cut list could hide a record behind made-up ids. */
const idList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : []).map(recordId).filter((id): id is string => id !== undefined && id.length === 36);

/** Settings are stored as text. In the shape the request sends, "50" and 50 (or "" and null) do not look like a change. */
const inShapeOf = (stored: unknown, sent: unknown): unknown => {
  if (stored === '' && sent === null) return null;
  if (typeof stored !== 'string' || sent === null || !['number', 'boolean', 'object'].includes(typeof sent)) return stored ?? null;
  try {
    const value: unknown = JSON.parse(stored);
    return typeof value === typeof sent ? value : stored;
  } catch {
    return stored;
  }
};

/** Request field → key in site_settings. A city without its own value shows the one for all cities. */
const settings = (fields: Record<string, string>, perCity = false): Read => async ({ body, cityId }) => {
  const city = perCity ? cityId : null;
  const found = await rows(
    'SELECT key, value, city_id FROM site_settings WHERE key = ANY($1::text[]) AND (city_id IS NULL OR city_id = $2)',
    [Object.values(fields), city]
  );
  const own = new Map(found.filter((r) => r.city_id).map((r) => [r.key, r.value]));
  const general = new Map(found.filter((r) => !r.city_id).map((r) => [r.key, r.value]));
  return {
    ...Object.fromEntries(Object.entries(fields).map(([f, key]) => [f, inShapeOf(own.has(key) ? own.get(key) : general.get(key), body[f])])),
    ...(city ? { city_id: city, set_for: own.size > 0 ? 'this city' : 'all cities' } : {}),
  };
};
const sameNames = (keys: string[]): Record<string, string> => Object.fromEntries(keys.map((k) => [k, k]));

const attaCharges: Read = async ({ body }) => {
  const fields = ['service_charge', 'milling_charge_per_kg', 'delivery_charge', 'free_delivery_threshold_kg'];
  const found = await rows('SELECT key, value FROM system_settings WHERE key = ANY($1::text[])', [fields.map((f) => `atta_${f}`)]);
  const stored = new Map(found.map((r) => [r.key, r.value]));
  return Object.fromEntries(fields.map((f) => [f, inShapeOf(stored.get(`atta_${f}`), body[f])]));
};

const whatsappLinks: Read = async () => {
  const found = await rows('SELECT city_id, value FROM site_settings WHERE key = $1 ORDER BY city_id', [WHATSAPP_ORDER_URL_KEY]);
  return {
    global_whatsapp_order_url: found.find((r) => !r.city_id)?.value ?? null,
    cities: found.filter((r) => r.city_id).map((r) => ({ city_id: r.city_id, whatsapp_order_url: r.value })),
  };
};

const role: Read = ({ ids }) =>
  first(
    `SELECT r.*, ARRAY(SELECT p.code FROM admin_role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                        WHERE rp.role_id = r.id ORDER BY p.code)::text[] AS permissions
       FROM admin_roles r WHERE r.id = $1`,
    [ids[0]]
  );

const staffAccount: Read = ({ ids }) =>
  first(
    `SELECT u.id, u.full_name, u.phone, u.email, u.role, u.status, u.admin_role_id AS role_id, r.name AS role_name
       FROM users u LEFT JOIN admin_roles r ON r.id = u.admin_role_id WHERE u.id = $1`,
    [ids[0]]
  );

/** A rider's name and phone are on the user account; the rider form changes them too. */
const rider: Read = ({ ids }) =>
  first('SELECT u.full_name, u.phone, u.email, r.* FROM riders r JOIN users u ON u.id = r.user_id WHERE r.id = $1', [ids[0]]);

const basket: Read = ({ ids }) =>
  first(
    `SELECT b.*, COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', i.product_id, 'quality', i.quality, 'quantity', i.quantity, 'unit', i.unit) ORDER BY i.created_at, i.id)
                             FROM basket_items i WHERE i.basket_id = b.id), '[]'::jsonb) AS items
       FROM baskets b WHERE b.id = $1`,
    [ids[0]]
  );

const riderRates: Read = async ({ ids }) => {
  const r = await first('SELECT urgent_delivery_charge FROM riders WHERE id = $1', [ids[0]]);
  if (!r) return null;
  const charges = await rows(
    `SELECT c.time_slot_id, ts.slot_name, c.charge_per_order::float8 AS charge_per_order
       FROM rider_delivery_charges c LEFT JOIN time_slots ts ON ts.id = c.time_slot_id
      WHERE c.rider_id = $1 ORDER BY ts.start_time, c.time_slot_id`,
    [ids[0]]
  );
  return { urgent_charge: r.urgent_delivery_charge === null ? null : Number(r.urgent_delivery_charge), charges };
};

const profitFormula: Read = async ({ cityId }) => {
  if (!cityId) return null;
  const formula = await first(
    `SELECT freshbazar_enabled AS enabled, freshbazar_mode AS mode, freshbazar_per_order::float8 AS per_order,
            freshbazar_margin_percent::float8 AS margin_percent FROM profit_settings WHERE city_id = $1`,
    [cityId]
  );
  const shares = await rows(
    'SELECT category_id, percent::float8 AS percent FROM profit_category_shares WHERE city_id = $1 ORDER BY category_id',
    [cityId]
  );
  return { ...(formula ?? { enabled: null, mode: null, per_order: null, margin_percent: null }), category_shares: shares, city_id: cityId };
};

const movedProducts: Read = async ({ body }) => ({
  products: await rows('SELECT id, name_en, category_id FROM products WHERE id = ANY($1::uuid[]) ORDER BY id', [idList(body.product_ids)]),
});

const orderList: Read = async ({ body }) => ({
  orders: await rows(
    `SELECT id, order_number, status, payment_status, paid_amount, rider_id FROM orders WHERE id = ANY($1::uuid[]) ORDER BY id`,
    [idList(body.order_ids)]
  ),
});

const orderLine: Read = ({ ids }) =>
  first(
    `SELECT i.product_name, i.quantity, i.unit, i.unit_price, i.weight_kg::float8 AS weight_kg, i.total_price,
            o.order_number, o.status AS order_status, o.total_amount AS order_total
       FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.id = $1 AND i.id = $2`,
    [ids[0], ids[1]]
  );

const attendance: Read = async ({ ids, body }) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date))) return null;
  const mark = await first('SELECT date, status, note FROM worker_attendance WHERE worker_id = $1 AND date = $2', [ids[0], body.date]);
  return mark ?? { date: body.date, status: null, note: null };
};

/** A customer's address: what staff can change, without a second copy of where the person lives. */
const address: Read = ({ ids }) =>
  first(
    `SELECT id, user_id, house_number, area_name, city, location IS NOT NULL AS has_location, door_picture_url IS NOT NULL AS has_door_picture
       FROM addresses WHERE id = $1`,
    [ids[0]]
  );

const prefixed = (prefix: string, fields: string[]) => Object.fromEntries(fields.map((f) => [f, `${prefix}${f}`]));

/** Routes → what is kept, in words (the unit test lists them), and how it is read. API keys are never read. */
const READERS: [string[], string, Read][] = [
  [['PUT /settings/delivery'], 'delivery charges', settings({
    base_charge: DELIVERY_SETTING_KEYS.baseCharge, free_delivery_threshold: DELIVERY_SETTING_KEYS.freeThreshold,
    express_charge: DELIVERY_SETTING_KEYS.expressCharge, urgent_charge: DELIVERY_SETTING_KEYS.urgentCharge,
    urgent_eta: DELIVERY_SETTING_KEYS.urgentEta, slot_cutoff_percent: DELIVERY_SETTING_KEYS.slotCutoffPercent,
  }, true)],
  [['PUT /settings/atta-charges'], 'atta charges', attaCharges],
  [['PUT /settings/business-hours'], 'business hours', settings({ hours: 'business_hours_data' })],
  [['PUT /settings/time-slots/:id', 'DELETE /settings/time-slots/:id'], 'time slot', rowOf('time_slots')],
  [['PUT /settings/platform'], 'platform switches', settings(sameNames([ATTA_CHAKKI_ENABLED_KEY]))],
  [['PUT /settings/ai-chat'], 'chat settings, never the key', settings(prefixed('ai_chat_', ['provider', 'model', 'base_url', 'disabled']))],
  [['PUT /corruption-audit/settings'], 'audit AI settings, never the key', settings(prefixed('audit_ai_', ['provider', 'model', 'base_url', 'language']))],
  [['PUT /restaurants/settings'], 'restaurant delivery charges', settings({
    base_charge: 'restaurant_delivery_base_charge', free_delivery_threshold: 'restaurant_free_delivery_threshold',
    urgent_charge: 'restaurant_delivery_urgent_charge', urgent_eta: 'restaurant_delivery_urgent_eta', slot_cutoff_percent: 'restaurant_slot_cutoff_percent',
  })],
  [['PUT /marketing/settings'], 'marketing settings', settings({
    ...prefixed('marketing_', ['fb_pixel_id', 'google_tag_id']), ...prefixed('marketing_abandoned_', ['reminder_enabled', 'reminder_delay_hours']),
  })],
  [['PUT /service-areas/messages'], 'out-of-area message', settings({
    title: SERVICE_AREA_KEYS.title, message_en: SERVICE_AREA_KEYS.messageEn, message_ur: SERVICE_AREA_KEYS.messageUr, whatsapp: SERVICE_AREA_KEYS.whatsapp,
  })],
  [['PUT /work-as-rider'], 'work-as-rider page', settings(prefixed('rider_page_', ['intro', 'benefits', 'hours', 'terms']))],
  [['PUT /site-settings/brand', 'DELETE /site-settings/brand'], 'logo', settings(sameNames([BRAND_LOGO_URL_KEY, BRAND_LOGO_STORAGE_PATH_KEY]))],
  [['PUT /site-settings/favicon', 'DELETE /site-settings/favicon'], 'favicon', settings(sameNames([BRAND_FAVICON_URL_KEY, BRAND_FAVICON_STORAGE_PATH_KEY]))],
  [['PUT /site-settings/hero', 'DELETE /site-settings/hero'], 'hero picture', settings(sameNames([HERO_IMAGE_URL_KEY, HERO_IMAGE_STORAGE_PATH_KEY]), true)],
  [['PUT /site-settings/banner'], 'banner', settings(sameNames([...BANNER_KEYS]), true)],
  [['PUT /site-settings/app-widget', 'DELETE /site-settings/app-widget'], 'app widget', settings({
    enabled: APP_WIDGET_KEYS.enabled, title: APP_WIDGET_KEYS.title, message: APP_WIDGET_KEYS.message,
    message_ur: APP_WIDGET_KEYS.messageUr, button_text: APP_WIDGET_KEYS.buttonText, article_id: APP_WIDGET_KEYS.articleId,
  }, true)],
  [['PUT /site-settings/whatsapp-order'], 'WhatsApp link', settings(sameNames([WHATSAPP_ORDER_URL_KEY]), true)],
  [['PUT /site-settings/whatsapp-order/bulk'], 'WhatsApp links of all cities', whatsappLinks],
  [['PUT /baskets/:id', 'DELETE /baskets/:id'], 'basket with its items', basket],
  [['PUT /riders/:id/delivery-charges'], 'rider rates', riderRates],
  [['PUT /roles/:id', 'DELETE /roles/:id'], 'role with its permissions', role],
  [['PUT /roles/assign/:id', 'PUT /roles/users/:id', 'DELETE /roles/users/:id'], 'staff account with its role', staffAccount],
  [['PUT /profile'], 'own name and e-mail', ({ userId }) => first('SELECT full_name, email, preferred_language, notification_enabled FROM users WHERE id = $1', [userId])],
  [['PUT /profit-settings'], 'profit formula', profitFormula],
  [['PATCH /products/move-category'], 'category of each product', movedProducts],
  [['PUT /orders/bulk-status'], 'status of each order', orderList],
  [['PUT /orders/:id/items/:id/weight'], 'order line', orderLine],
  [['PUT /restaurants/orders/:id/status'], 'orders row', rowOf('orders')],
  [['POST /workers/:id/attendance'], 'mark of that day', attendance],
  [['POST /ocp/shortages/:id/resolve'], 'shortage', rowOf('ocp_stock_shortages')],
  [['POST /ocp/settlements/:id/receive', 'POST /ocp/settlements/:id/reject'], 'OCP settlement', rowOf('ocp_settlements')],
  [
    ['PUT /addresses/:id/house-number', 'DELETE /addresses/:id/door-picture', 'DELETE /addresses/:id/location', 'DELETE /addresses/:id'],
    'house number, area, had a pin / picture', address,
  ],
  [['PUT /rider-applications/:id'], 'application status and notes', ({ ids }) => first('SELECT id, status, admin_notes, city FROM rider_applications WHERE id = $1', [ids[0]])],
  [['PUT /franchise-inquiries/:id'], 'inquiry status', ({ ids }) => first('SELECT id, status, city FROM franchise_inquiries WHERE id = $1', [ids[0]])],
];
const READER_OF = new Map(READERS.flatMap(([routes, keeps, read]) => routes.map((r) => [r, { keeps, read }] as const)));

/** What is kept for this route ("GET" and unknown addresses: nothing). `path` in the form of plainRoutePath. */
export function beforeReader(method: string, path: string): { keeps: string; read: Read; ids: string[] } | null {
  const segments = path.split('/').filter(Boolean);
  const ids = segments.map(recordId).filter((id): id is string => id !== undefined);
  const shape = `${method} /${segments.map((s) => (recordId(s) === undefined ? s : ':id')).join('/')}`;
  const own = READER_OF.get(shape);
  if (own) return { ...own, ids };
  // Only /<records>/<id>…: in /<records>/<part>/<id> the id belongs to another table.
  if (segments.length < 2 || recordId(segments[1]) === undefined) return null;
  if (segments[0] === 'riders') return { keeps: 'rider with name and phone', read: rider, ids };
  const table = Object.prototype.hasOwnProperty.call(ROW_TABLES, segments[0]) ? ROW_TABLES[segments[0]] : undefined;
  return table ? { keeps: `${table} row`, read: rowOf(table), ids } : null;
}

/** A read that hangs may not hold the change back for longer than this. */
const LONGEST_WAIT_MS = 5000;

/** The values from before the change, or null when nothing is kept. Never throws. */
export async function valuesBefore(method: string, path: string, asked: Omit<Asked, 'ids' | 'body'> & { body: unknown }): Promise<unknown> {
  const reader = beforeReader(method, path);
  if (!reader) return null;
  const body = asked.body && typeof asked.body === 'object' ? (asked.body as Values) : {};
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      reader.read({ ...asked, body, ids: reader.ids }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${LONGEST_WAIT_MS} ms`)), LONGEST_WAIT_MS); }),
    ]);
  } catch (err) {
    // Class 22: what was typed names no record at all — the change itself will be refused.
    if (/^22/.test(String((err as { code?: string })?.code ?? ''))) return null;
    logger.error('Could not read the old values for the audit log', { route: `${method} ${path}`, keeps: reader.keeps, error: (err as Error)?.message });
    // Not awaited: telling the owner must not hold the change back either.
    void reportJobFailure('audit_old_value', 'Audit log (old values)', err, {
      title: 'A staff action was recorded without its old value',
      message: `For "${method} ${path}" the values from before the change (${reader.keeps}) could not be read. The action and the new values are in the audit log. If this repeats, have the server checked.`,
    }).catch(() => undefined);
    return { old_value_not_read: true };
  } finally {
    clearTimeout(timer);
  }
}
