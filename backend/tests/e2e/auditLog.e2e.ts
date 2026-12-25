// ============================================================================
// The staff-action log against a real Postgres, driven over HTTP: every change
// leaves an entry with the old AND the new values, under the real record id,
// whatever the request carries — and never a password, PIN or code.
// ============================================================================
import net from 'net';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const PORT = process.env.E2E_AUDIT_PORT || '3992';
const BASE = `http://localhost:${PORT}/api`;
const OTP = '123789';
const suite = DATABASE_URL ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
async function api(method: string, url: string, token?: string | null, body?: unknown): Promise<{ status: number; message: string; data: any }> {
  const form = body instanceof FormData;
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : form ? (body as FormData) : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => ({}));
  return { status: res.status, message: json.message, data: json.data };
}

suite('the staff-action log', () => {
  let db: any;
  let owner = '';
  let city = '';
  let category = '';
  let product = '';
  const tag = `a${Date.now().toString(36)}`;
  const one = async (sql: string, p: unknown[] = []) => Object.values((await db.query(sql, p)).rows[0] ?? {})[0] as any;
  async function until<T>(read: () => Promise<T | undefined | null>, ms = 8000): Promise<T> {
    for (let t = 0; t < ms; t += 100) {
      const v = await read();
      if (v) return v;
      await new Promise((r) => { setTimeout(r, 100); });
    }
    throw new Error('nothing came');
  }
  const entry = (where: string, p: unknown[]) =>
    until<any>(async () => (await db.query(`SELECT * FROM audit_logs WHERE ${where} ORDER BY created_at DESC LIMIT 1`, p)).rows[0]);
  const priceForm = (price: string, extra: Record<string, string> = {}) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ price, name_en: `Audit ${tag}`, ...extra })) f.append(k, v);
    return f;
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL, DB_SSL: 'false', PORT, NODE_ENV: 'development',
      JWT_SECRET: process.env.JWT_SECRET || 'e'.repeat(64),
      JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || 'f'.repeat(64),
      ADMIN_PHONE: '03001112222', ADMIN_PASSWORD: 'Admin12345',
      OTP_BYPASS_ENABLED: 'true', OTP_BYPASS_CODE: OTP,
    });
    await import('../../src/app');
    for (let i = 0; i < 240; i++) {
      try { if ((await fetch(`http://localhost:${PORT}/ready`)).status === 200) break; } catch { /* not yet */ }
      await new Promise((r) => { setTimeout(r, 250); });
    }
    const { Pool } = require('pg');
    db = new Pool({ connectionString: DATABASE_URL });
    let s = await api('POST', '/admin/login', null, { phone: '03001112222', password: 'Admin12345' });
    if (s.data?.requires_otp) s = await api('POST', '/admin/login', null, { phone: '03001112222', password: 'Admin12345', otp: OTP });
    owner = s.data.tokens.accessToken;
    city = await one(`INSERT INTO service_cities (name, province, is_active) VALUES ($1, 'Punjab', true) RETURNING id`, [`Audit ${tag}`]);
    category = await one(`INSERT INTO categories (name_en, name_ur, slug, city_id) VALUES ('Audit', 'آڈٹ', $1, $2) RETURNING id`, [`audit-${tag}`, city]);
    product = await one(
      `INSERT INTO products (name_en, name_ur, slug, category_id, city_id, price, unit_type, stock_quantity) VALUES ($1, 'آڈٹ', $1, $2, $3, 200, 'kg', 5) RETURNING id`,
      [`Audit ${tag}`, category, city]
    );
  }, 120000);

  afterAll(async () => {
    await db.query('DROP TRIGGER IF EXISTS audit_test_refuse ON audit_logs');
    await db.query('DROP FUNCTION IF EXISTS audit_test_refuse()');
    await db.end();
  });

  it('a price change from the panel (a form) keeps the old and the new price', async () => {
    const r = await api('PUT', `/admin/products/${product}?city_id=${city}`, owner, priceForm('150'));
    expect([r.status, r.message]).toEqual([200, expect.any(String)]);
    const e = await entry(`resource = 'products' AND resource_id = $1 AND status = 'success'`, [product]);
    expect(e.old_data.price).toBe('200.00');
    expect(Number(e.new_data.price)).toBe(150);
    // Dates of the old row are dates, not empty objects.
    expect(new Date(e.old_data.created_at).getTime()).toBeGreaterThan(0);
  });

  it('the id written another way is still logged under the real id, and the price-cut limit still sees it', async () => {
    const plain = product.replace(/-/g, '').toUpperCase();
    expect((await api('PUT', `/admin/products/${plain}?city_id=${city}`, owner, priceForm('140'))).status).toBe(200);
    const e = await entry(`resource_id = $1 AND new_data->>'price' = '140'`, [product]);
    expect(e.old_data.price).toBe('150.00');
  });

  it.each([
    ['half of a two-part character', '"x\\ud800y"'],
    ['U+0000', '"x\\u0000y"'],
    ['thousands of nested levels', `${'['.repeat(5000)}1${']'.repeat(5000)}`],
  ])('a request carrying %s leaves its entry', async (_name, raw) => {
    const before = Number(await one('SELECT COUNT(*) FROM audit_logs'));
    const path = `/admin/products/${product}/toggle-active`;
    await api('PATCH', path, owner, `{"note":${raw},"is_active":true}`);
    await api('PUT', path, owner, `{"note":${raw},"is_active":true}`);
    await until(async () => Number(await one('SELECT COUNT(*) FROM audit_logs')) > before);
    // And the server is still there.
    expect((await fetch(`http://localhost:${PORT}/ready`)).status).toBe(200);
  });

  it('a change whose sender hung up before the answer is recorded', async () => {
    // The change waits on this lock, so the sender is surely gone before the answer.
    const lock = await db.connect();
    await lock.query('BEGIN');
    await lock.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [product]);
    const body = JSON.stringify({ price: 131 });
    await new Promise<void>((resolve) => {
      const s = net.connect(Number(PORT), 'localhost', () => {
        s.write(`PUT /api/admin/products/${product}?city_id=${city} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${owner}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
        setTimeout(() => { s.destroy(); resolve(); }, 800);
      });
    });
    await new Promise((r) => { setTimeout(r, 300); });
    await lock.query('COMMIT');
    lock.release();
    const e = await entry(`resource_id = $1 AND new_data->>'price' = '131'`, [product]);
    expect(e.old_data.price).toBe('140.00');
    expect(await one('SELECT price FROM products WHERE id = $1', [product])).toBe('131.00');
  });

  it('a new staff login is logged once and without its password', async () => {
    const role = (await api('POST', '/admin/roles', owner, { name: `Audit ${tag}`, city_id: city, permissions: ['products.view'] })).data.id;
    const phone = `0348${String(Math.floor(1000000 + Math.random() * 8999999))}`;
    const made = await api('POST', '/admin/roles/users', owner, { phone, password: 'Hidden98765', full_name: `Staff ${tag}`, role_id: role });
    expect(made.status).toBeLessThan(300);
    const e = await entry(`new_data->>'full_name' = $1`, [`Staff ${tag}`]);
    expect(e.new_data.password).toBe('[REDACTED]');
    expect(e.resource).toBe('users');
    await new Promise((r) => { setTimeout(r, 500); });
    expect(Number(await one(`SELECT COUNT(*) FROM audit_logs WHERE new_data->>'full_name' = $1`, [`Staff ${tag}`]))).toBe(1);
    expect(Number(await one(`SELECT COUNT(*) FROM audit_logs WHERE new_data::text LIKE '%Hidden98765%' OR old_data::text LIKE '%$2_$%'`))).toBe(0);
  });

  it('a deleted record keeps its last values', async () => {
    const id = await one(`INSERT INTO service_areas (city_id, name, polygon) VALUES ($1, $2, $3) RETURNING id`, [city, `Area ${tag}`, JSON.stringify([[74.1, 32.1], [74.2, 32.1], [74.2, 32.2]])]);
    expect((await api('DELETE', `/admin/service-areas/${id}`, owner)).status).toBe(200);
    expect((await entry(`resource_id = $1`, [String(id)])).old_data.name).toBe(`Area ${tag}`);
  });

  it('the price-dip check sees who lowered a price, not who only saved the form', async () => {
    // Saved again with the same price: the form sends it, nothing moved.
    expect((await api('PUT', `/admin/products/${product}?city_id=${city}`, owner, priceForm('131'))).status).toBe(200);
    await entry(`resource_id = $1 AND old_data->>'price' = '131.00'`, [product]);
    const { priceMoved } = require('../../src/services/corruptionAudit/signals/moneySignals');
    const count = async (d: string) => Number(await one(`SELECT COUNT(*) FROM audit_logs a WHERE a.resource_id = $1 AND a.action LIKE 'PUT%' AND ${priceMoved(d)}`, [product]));
    expect(await count('<')).toBe(3); // 200 → 150 → 140 → 131
    expect(await count('>')).toBe(0);
  });

  it('an entry the database refuses is kept without details and the owner is told', async () => {
    await db.query(`CREATE FUNCTION audit_test_refuse() RETURNS trigger AS $$ BEGIN
      IF NEW.new_data::text LIKE '%refuse-me-${tag}%' THEN RAISE EXCEPTION 'refused by the test'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await db.query('CREATE TRIGGER audit_test_refuse BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_test_refuse()');
    expect((await api('PUT', `/admin/products/${product}?city_id=${city}`, owner, priceForm('130', { description_en: `refuse-me-${tag}` }))).status).toBe(200);
    const e = await entry(`resource_id = $1 AND error_message = 'Details could not be stored'`, [product]);
    expect(e.admin_id).toBeTruthy();
    const bell = await until<any>(async () => (await db.query(`SELECT title, message FROM notifications WHERE type = 'job_failed' ORDER BY created_at DESC LIMIT 1`)).rows[0]);
    expect(bell.title).toBe('A staff action was not recorded');
  }, 20000);
});
