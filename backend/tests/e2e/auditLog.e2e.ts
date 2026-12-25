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
async function api(method: string, url: string, token?: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; message: string; data: any }> {
  const form = body instanceof FormData;
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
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

  it('an address typed in capitals: same record in the log, and the 24-hour price guard still counts it', async () => {
    const staffRole = (await api('POST', '/admin/roles', owner, { name: `Pricer ${tag}`, city_id: city, permissions: ['products.view', 'products.update'] })).data.id;
    const phone = `0347${String(Math.floor(1000000 + Math.random() * 8999999))}`;
    expect((await api('POST', '/admin/roles/users', owner, { phone, password: 'Hidden98765', full_name: `Pricer ${tag}`, role_id: staffRole })).status).toBeLessThan(300);
    let s = await api('POST', '/admin/login', null, { phone, password: 'Hidden98765' });
    if (s.data?.requires_otp) s = await api('POST', '/admin/login', null, { phone, password: 'Hidden98765', otp: OTP });
    const staff = s.data.tokens.accessToken;
    const id = await one(
      `INSERT INTO products (name_en, name_ur, slug, category_id, city_id, price, unit_type, stock_quantity) VALUES ($1, 'آڈٹ', $1, $2, $3, 1000, 'kg', 5) RETURNING id`,
      [`Audit caps ${tag}`, category, city]
    );
    expect((await api('PUT', `/admin/PRODUCTS/${id.toUpperCase()}/`, staff, priceForm('750', { name_en: `Audit caps ${tag}` }))).status).toBe(200);
    const e = await entry(`resource_id = $1 AND new_data->>'price' = '750'`, [id]);
    expect([e.resource, e.old_data?.price]).toEqual(['products', '1000.00']);
    // 750 → 550 alone is within the limit, 1000 → 550 is not.
    const again = await api('PUT', `/admin/PRODUCTS/${id}`, staff, priceForm('550', { name_en: `Audit caps ${tag}` }));
    expect([again.status, again.message]).toEqual([400, expect.stringContaining('within the last 24 hours')]);
  });

  describe('settings and side tables keep what was there before', () => {
    let saved: { site: any[]; system: any[] };
    let CH: Record<string, string>;
    beforeAll(async () => {
      saved = {
        site: (await db.query('SELECT * FROM site_settings WHERE city_id IS NULL')).rows,
        system: (await db.query('SELECT key, value FROM system_settings')).rows,
      };
      CH = { 'X-City-Id': city };
    });
    afterAll(async () => {
      await db.query('DELETE FROM site_settings WHERE city_id IS NULL');
      for (const r of saved.site) await db.query('INSERT INTO site_settings (id, key, value, updated_by) VALUES ($1, $2, $3, $4)', [r.id, r.key, r.value, r.updated_by]);
      for (const r of saved.system) await db.query('UPDATE system_settings SET value = $2 WHERE key = $1', [r.key, r.value]);
    });
    /** Runs one change and gives back its entry. */
    const change = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> => {
      const from = await one('SELECT clock_timestamp()');
      const r = await api(method, url, owner, body, headers);
      expect({ url, status: r.status < 300 ? 'ok' : `${r.status} ${r.message}` }).toEqual({ url, status: 'ok' });
      const path = url.replace(/^\/(admin|finance)/, '').split('?')[0];
      return entry(`action = $1 AND created_at >= $2`, [`${method} ${path}`, from]);
    };

    const day = (open: string) => ({ hours: [{ day: 'Monday', open, close: '21:00', is_open: true }] });
    const widget = (title: string) => ({ enabled: true, title, message: `m ${title}`, message_ur: '', button_text: '', article_id: null });
    const banner = (t: string) => ({ banner_left_text: t, banner_middle_text: t, banner_right_text_en: t, banner_right_text_ur: t, banner_ticker_items: [t, 'x'] });
    it.each<[string, unknown, unknown, 'city' | 'all']>([
      ['/admin/settings/delivery', { base_charge: 0, free_delivery_threshold: 1500, express_charge: 90, urgent_charge: 250, urgent_eta: '45 min', slot_cutoff_percent: 50 }, { base_charge: 120 }, 'city'],
      ['/admin/settings/atta-charges', { service_charge: 11, milling_charge_per_kg: 5.5, delivery_charge: 70, free_delivery_threshold_kg: 40 }, { service_charge: 12 }, 'all'],
      ['/admin/settings/business-hours', day('08:00'), day('10:00'), 'all'],
      ['/admin/settings/platform', { atta_chakki_enabled: true }, { atta_chakki_enabled: false }, 'all'],
      ['/admin/settings/ai-chat', { provider: 'gemini', model: 'm-1', base_url: 'https://a.example', disabled: true }, { provider: 'openai', disabled: false, api_key: 'sk-hidden-98765' }, 'all'],
      ['/admin/corruption-audit/settings', { provider: 'gemini', model: 'm-1', language: 'english' }, { model: 'm-2', api_key: 'sk-hidden-98765' }, 'all'],
      ['/admin/restaurants/settings', { base_charge: 10, free_delivery_threshold: 900, urgent_charge: 5, urgent_eta: '1 h', slot_cutoff_percent: 40 }, { base_charge: 20 }, 'all'],
      ['/admin/marketing/settings', { fb_pixel_id: '111', google_tag_id: 'G-1', reminder_enabled: true, reminder_delay_hours: 4 }, { fb_pixel_id: '222', reminder_enabled: false, reminder_delay_hours: 5 }, 'all'],
      ['/admin/service-areas/messages', { title: 't1', message_en: 'e1', message_ur: 'u1', whatsapp: '03001234567' }, { title: 't2' }, 'all'],
      ['/admin/work-as-rider', { intro: 'i1', benefits: 'b1', hours: 'h1', terms: 'c1' }, { intro: 'i2' }, 'all'],
      ['/admin/site-settings/banner', banner('one'), banner('two'), 'city'],
      ['/admin/site-settings/app-widget', widget('one'), widget('two'), 'city'],
      ['/admin/site-settings/whatsapp-order', { whatsapp_order_url: 'https://wa.me/923001234567' }, { whatsapp_order_url: 'https://wa.me/923007654321' }, 'city'],
      ['/finance/profit-settings', { enabled: true, mode: 'per_order_fixed', per_order: 25, margin_percent: 3 }, { enabled: false, mode: 'category_percent' }, 'city'],
      ['/admin/profile', { full_name: 'Owner One', email: 'one@example.com' }, { full_name: 'Owner Two' }, 'all'],
    ])('PUT %s', async (url, a, b, scope) => {
      const headers = scope === 'city' ? CH : {};
      await change('PUT', url, a, headers);
      const e = await change('PUT', url, { ...(a as object), ...(b as object) }, headers); // the panel sends the whole form
      expect(e.old_data).toMatchObject(a as object);
      if (scope === 'city') expect(e.old_data.city_id).toBe(city);
      expect(JSON.stringify([e.old_data, e.new_data])).not.toContain('sk-hidden');
    });

    it('a changed AI key: neither the old nor the new one is in the log', async () => {
      const e = await change('PUT', '/admin/settings/ai-chat', { api_key: 'sk-hidden-again-98765' });
      expect(e.old_data).toMatchObject({ provider: 'openai', disabled: 'false' });
      expect(Number(await one(`SELECT COUNT(*) FROM audit_logs WHERE new_data::text LIKE '%sk-hidden%' OR old_data::text LIKE '%sk-hidden%' OR old_data::text LIKE '%api_key%'`))).toBe(0);
    });

    it('a city going back to the general values, and its widget, hero picture and link removed', async () => {
      const reset = await change('PUT', '/admin/settings/delivery', { reset_to_global: true }, CH);
      expect(reset.old_data).toMatchObject({ base_charge: '120', free_delivery_threshold: '1500', set_for: 'this city' });
      const gone = await change('DELETE', '/admin/site-settings/app-widget', undefined, CH);
      expect(gone.old_data).toMatchObject({ title: 'two', set_for: 'this city' });
      await db.query(`INSERT INTO site_settings (key, value, city_id) VALUES ('hero_image_url', 'https://pics.example/hero.jpg', $1)`, [city]);
      expect((await change('DELETE', '/admin/site-settings/hero', undefined, CH)).old_data).toMatchObject({ hero_image_url: 'https://pics.example/hero.jpg' });
      const bulk = await change('PUT', '/admin/site-settings/whatsapp-order/bulk', { global_whatsapp_order_url: '', cities: [{ city_id: city, whatsapp_order_url: '' }] });
      expect(bulk.old_data.cities).toContainEqual({ city_id: city, whatsapp_order_url: 'https://wa.me/923007654321' });
    });

    it('a time slot, before the change and before it is deleted', async () => {
      const slot = (await api('POST', '/admin/settings/time-slots', owner, { start_time: '01:00', end_time: '02:00', max_orders: 7 }, CH)).data.id;
      const e = await change('PUT', `/admin/settings/time-slots/${slot}`, { max_orders: 9 }, CH);
      expect([e.resource_id, e.old_data.max_orders]).toEqual([slot, 7]);
      expect((await change('DELETE', `/admin/settings/time-slots/${slot}`, undefined, CH)).old_data.max_orders).toBe(9);
    });

    it("a rider's rates, name and phone — not the licence, CNIC or bank account", async () => {
      const user = await one(`INSERT INTO users (phone, full_name, role) VALUES ($1, 'Audit Rider', 'rider') RETURNING id`, [`+92346${String(Date.now()).slice(-7)}`]);
      const rider = await one(
        `INSERT INTO riders (user_id, cnic, vehicle_type, vehicle_number, city_id, driving_license_number, bank_account_number, bank_name) VALUES ($1, $2, 'bike', $3, $4, 'LIC-98765', 'PK-98765', 'HBL') RETURNING id`,
        [user, `35200${String(Date.now()).slice(-8)}`, `AUD-${tag}`, city]
      );
      const slot = await one(`INSERT INTO time_slots (slot_name, start_time, end_time, city_id) VALUES ('Rates', '03:00', '04:00', $1) RETURNING id`, [city]);
      const rates = (n: number) => ({ urgent_charge: n + 5, charges: [{ time_slot_id: slot, charge_per_order: n }] });
      await change('PUT', `/admin/riders/${rider}/delivery-charges`, rates(60), CH);
      const e = await change('PUT', `/admin/riders/${rider}/delivery-charges`, rates(80), CH);
      expect(e.old_data).toEqual({ urgent_charge: 65, charges: [{ time_slot_id: slot, slot_name: 'Rates', charge_per_order: 60 }] });
      const status = await change('PATCH', `/admin/riders/${rider}/verify`, { verification_status: 'verified' }, CH);
      expect(status.old_data).toMatchObject({ full_name: 'Audit Rider', vehicle_number: `AUD-${tag}`, driving_license_number: '[REDACTED]', bank_account_number: '[REDACTED]', cnic: '[REDACTED]' });
    });

    it('the permissions a role had, and the role a staff member had', async () => {
      const make = async (n: string, permissions: string[]) => (await api('POST', '/admin/roles', owner, { name: `${n} ${tag}`, city_id: city, permissions })).data.id;
      const [r1, r2] = [await make('First', ['orders.view', 'orders.update']), await make('Second', ['products.view'])];
      const e = await change('PUT', `/admin/roles/${r1}`, { permissions: ['orders.view', 'orders.refund'] });
      expect(e.old_data).toMatchObject({ name: `First ${tag}`, permissions: ['orders.update', 'orders.view'] });
      const phone = `0345${String(Math.floor(1000000 + Math.random() * 8999999))}`;
      const made = await api('POST', '/admin/roles/users', owner, { phone, password: 'Hidden98765', full_name: `Moved ${tag}`, role_id: r1 });
      const id = made.data.id ?? (await one('SELECT id FROM users WHERE full_name = $1', [`Moved ${tag}`]));
      const moved = await change('PUT', `/admin/roles/assign/${id}`, { role_id: r2 });
      expect([moved.resource_id, moved.old_data]).toEqual([id, expect.objectContaining({ role_id: r1, role_name: `First ${tag}`, full_name: `Moved ${tag}` })]);
      expect(Object.keys(moved.old_data).join()).not.toMatch(/hash|password|pin/);
      expect((await change('DELETE', `/admin/roles/users/${id}`)).old_data).toMatchObject({ role_id: r2 });
    });

    it('the category of every moved product, the status of every order changed together, the items of a basket', async () => {
      const other = await one(`INSERT INTO categories (name_en, name_ur, slug, city_id) VALUES ('Audit 2', 'آڈٹ', $1, $2) RETURNING id`, [`audit2-${tag}`, city]);
      const e = await change('PATCH', '/admin/products/move-category', { product_ids: [product], category_id: other }, CH);
      expect(e.old_data.products).toEqual([{ id: product, name_en: expect.any(String), category_id: category }]);

      const buyer = await one(`SELECT id FROM users LIMIT 1`);
      const place = await one(`INSERT INTO addresses (user_id, written_address, city, location) VALUES ($1, 'Secret Street 5', $2, ST_SetSRID(ST_MakePoint(74, 32), 4326)) RETURNING id`, [buyer, `Audit ${tag}`]);
      const order = await one(
        `INSERT INTO orders (order_number, user_id, address_id, city_id, status, subtotal, total_amount, payment_method, delivery_address_snapshot)
         VALUES ($1, $2, $3, $4, 'pending', 100, 100, 'cash_on_delivery', '{}') RETURNING id`, [`AUD-${tag}`, buyer, place, city]);
      const number = await one('SELECT order_number FROM orders WHERE id = $1', [order]); // the database gives its own
      const bulk = await change('PUT', '/admin/orders/bulk-status', { order_ids: [order], status: 'confirmed' }, CH);
      expect(bulk.old_data.orders).toEqual([expect.objectContaining({ id: order, order_number: number, status: 'pending' })]);

      const house = await change('PUT', `/admin/addresses/${place}/house-number`, { house_number: 'B-7' }, CH);
      expect(house.old_data).toMatchObject({ house_number: null, has_location: true });
      expect((await change('DELETE', `/admin/addresses/${place}/location`, undefined, CH)).old_data).toMatchObject({ house_number: 'B-7', has_location: true });
      expect(Number(await one(`SELECT COUNT(*) FROM audit_logs WHERE resource = 'addresses' AND old_data::text LIKE '%Secret Street%'`))).toBe(0);

      const basket = await one(`INSERT INTO baskets (name, city_id, total_price) VALUES ($1, $2, 500) RETURNING id`, [`Basket ${tag}`, city]);
      await db.query(`INSERT INTO basket_items (basket_id, product_id, quantity) VALUES ($1, $2, 2)`, [basket, product]);
      const b = await change('PUT', `/admin/baskets/${basket}`, { total_price: 10, items: [{ product_id: product, quantity: 1 }] }, CH);
      expect(b.old_data).toMatchObject({ total_price: '500.00', items: [{ product_id: product, quantity: 2 }] });
    });

    it('a worker\'s attendance mark that is written over', async () => {
      const worker = (await api('POST', '/finance/workers', owner, { name: `Worker ${tag}`, designation: 'Packer', basic_salary: 30000 }, CH)).data;
      const id = worker.id ?? (await one('SELECT id FROM workers WHERE name = $1', [`Worker ${tag}`]));
      const first = await change('POST', `/finance/workers/${id}/attendance`, { date: '2026-12-01', status: 'absent' }, CH);
      expect(first.old_data).toEqual({ date: '2026-12-01', status: null, note: null });
      expect((await change('POST', `/finance/workers/${id}/attendance`, { date: '2026-12-01', status: 'present' }, CH)).old_data).toMatchObject({ status: 'absent' });
    });

    it('an old value that cannot be read: the change goes through, the entry says so, the owner is told', async () => {
      await db.query('ALTER TABLE rider_applications RENAME COLUMN admin_notes TO admin_notes_moved');
      let e;
      try {
        const id = await one(`INSERT INTO rider_applications (full_name, phone, city_id) VALUES ('Audit Applicant', '03001230000', $1) RETURNING id`, [city]);
        e = await change('PUT', `/admin/rider-applications/${id}`, { status: 'approved' }, CH);
      } finally {
        await db.query('ALTER TABLE rider_applications RENAME COLUMN admin_notes_moved TO admin_notes');
      }
      expect(e.old_data).toEqual({ old_value_not_read: true });
      const bell = await until<any>(async () => (await db.query(`SELECT message FROM notifications WHERE title = 'A staff action was recorded without its old value' LIMIT 1`)).rows[0]);
      expect(bell.message).toContain('application status and notes');
    });

    // Every settings reader and side-table reader runs against the real tables: a renamed column fails here.
    it('every reader works on the real database', async () => {
      const { beforeReader } = require('../../src/middleware/auditBefore');
      const { listExpressRoutes } = require('../../src/config/openapiRoutes');
      const app = require('express')();
      app.use('/api', require('../../src/routes').default);
      const id = '00000000-0000-4000-8000-000000000000';
      let read = 0;
      for (const r of listExpressRoutes(app).filter((x: any) => x.method !== 'GET' && /^\/api\/(admin|finance)\//.test(x.path))) {
        const reader = beforeReader(r.method, r.path.replace(/^\/api\/(admin|finance)/, '').replace(/:\w+/g, id));
        if (!reader) continue;
        await reader.read({ ids: reader.ids, body: { date: '2026-12-01', product_ids: [id], order_ids: [id] }, cityId: city, userId: id }).catch((err: Error) => { throw new Error(`${r.method} ${r.path}: ${err.message}`); });
        read += 1;
      }
      expect(read).toBeGreaterThan(90);
    });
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
