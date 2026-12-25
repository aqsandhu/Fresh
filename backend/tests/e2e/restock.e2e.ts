// ============================================================================
// SOLD OUT → NEW STOCK → ON SALE AGAIN (real database, over HTTP).
//
// Selling the last of a Quality-A item marked it out_of_stock and new stock
// never cleared the mark, so the shop showed the item while the cart and the
// checkout refused it. Checked here for every way stock comes in, for a newly
// copied city, for rows already stuck (migration 79) — and that an item the
// office switched off on purpose is NOT switched on by new stock.
// ============================================================================
import fs from 'fs';
import path from 'path';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const PORT = process.env.E2E_RESTOCK_PORT || '3994';
const BASE = `http://localhost:${PORT}`;
const OTP = '123789';
const suite = DATABASE_URL ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
const BM = path.join(__dirname, '..', '..', 'node_modules');

type Res = { status: number; body: any; data: any };
async function api(method: string, url: string, token?: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  const res = await fetch(`${BASE}/api${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = {};
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
  return { status: res.status, body: parsed, data: parsed?.data };
}
const phone = () => `0348${String(Math.floor(1000000 + Math.random() * 8999999))}`;

suite('real database — a sold-out item is on sale again once new stock is in', () => {
  const tag = Math.floor(Math.random() * 1e6);
  const tomorrow = new Date(Date.now() + (5 + 24) * 3600 * 1000).toISOString().slice(0, 10);
  const made: string[] = [];
  let db: any;
  let owner = '';
  let customer = '';
  let address = '';
  let slotId = '';
  let cityId = '';
  let category = '';
  let newCity = '';
  let H: Record<string, string> = {};

  const one = async (sql: string, params: unknown[] = []) => {
    const r = await db.query(sql, params);
    return r.rows[0] ? (Object.values(r.rows[0])[0] as any) : null;
  };
  const flag = (id: string) => one(`select stock_status from products where id = $1`, [id]);
  const onHand = async (id: string) => Number(await one(`select stock_quantity from products where id = $1`, [id]));
  const newProduct = async (name: string, stock: number) => {
    const id = await one(
      `insert into products (name_en, name_ur, slug, category_id, price, price_b, stock_quantity, city_id, is_active, unit_type)
       values ($1, $1, $2, $3, 200, 150, $4, $5, true, 'kg') returning id`,
      [`Restock ${name} ${tag}`, `restock-${name}-${tag}`, category, stock, cityId]);
    made.push(id);
    return id as string;
  };
  const emptyCart = () => db.query(`delete from cart_items where cart_id in (select id from carts where user_id = (select user_id from addresses where id = $1))`, [address]);
  const addToCart = async (id: string, quantity = 1, city = cityId) => {
    await emptyCart();
    return api('POST', '/cart/add', customer, { product_id: id, quantity, unit: 'full', city_id: city });
  };
  const checkout = () => api('POST', '/orders', customer, {
    address_id: address, city_id: cityId, time_slot_id: slotId, requested_delivery_date: tomorrow, payment_method: 'cash_on_delivery',
  });
  const order = async (id: string, quantity = 1) => {
    expect((await addToCart(id, quantity)).status).toBeLessThan(300);
    const placed = await checkout();
    expect(placed.status).toBe(201);
    return (placed.data?.id || placed.data?.order?.id) as string;
  };
  /** Order and deliver everything there is — the way an item really sells out. */
  const sellOut = async (id: string) => {
    const orderId = await order(id, await onHand(id));
    expect((await api('PUT', `/admin/orders/${orderId}/payment-received`, owner, { password: 'Admin12345', otp: OTP }, H)).status).toBe(200);
    expect(await onHand(id)).toBe(0);
    expect(await flag(id)).toBe('out_of_stock');
    expect((await addToCart(id)).status).toBe(400);
  };
  const buy = (id: string, grades: Record<string, number>, headers = H) => {
    const kg = Object.values(grades).reduce((a, b) => a + b, 0);
    return api('POST', '/finance/stock-purchase', owner, { product_id: id, raw_weight: kg, purchase_price: 100, supplier_name: 'E2E Mandi', ...grades }, headers);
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
      try { if ((await fetch(`${BASE}/ready`)).status === 200) break; } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    const { Client } = require(path.join(BM, 'pg'));
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    await db.query('DELETE FROM rate_limit_hits').catch(() => undefined);
    await db.query('DELETE FROM auth_lockouts').catch(() => undefined);
    cityId = await one(`select id from service_cities where name = 'Gujrat' limit 1`);
    H = { 'X-City-Id': cityId };
    let s = await api('POST', '/admin/login', null, { phone: '03001112222', password: 'Admin12345' });
    if (s.data?.requires_otp) s = await api('POST', '/admin/login', null, { phone: '03001112222', password: 'Admin12345', otp: OTP });
    owner = s.data.tokens.accessToken;
    const p = phone();
    await api('POST', '/auth/send-otp', null, { phone: p });
    customer = (await api('POST', '/auth/verify-register', null, { phone: p, code: OTP, full_name: 'E2E Restock' })).data.tokens.accessToken;
    address = (await api('POST', '/addresses', customer, { written_address: 'House 9, Street 1', area_name: 'Model Town', city: 'Gujrat', latitude: 32.57, longitude: 74.07 })).data.id;
    category = await one(
      `insert into categories (name_en, name_ur, slug, city_id, is_active) values ($1, $1, $2, $3, true) returning id`,
      [`Restock ${tag}`, `restock-${tag}`, cityId]);
    slotId = await one(`insert into time_slots (slot_name, start_time, end_time, status, max_orders) values ($1, '00:00', '23:59', 'available', 500) returning id`, [`Restock ${tag}`]);
  });

  afterAll(async () => {
    // Test rows must not show in the shop menu of the suites that follow.
    await db?.query(`update products set is_active = false where id = any($1::uuid[]) or city_id = $2`, [made, newCity || null]);
    await db?.query(`update categories set is_active = false where id = $1 or city_id = $2`, [category, newCity || null]);
    await db?.query(`update time_slots set status = 'unavailable' where id = $1`, [slotId]).catch(() => undefined);
    if (newCity) await api('DELETE', `/admin/cities/${newCity}`, owner);
    await db?.end().catch(() => undefined);
  });

  it('a stock purchase: sold out → bought again → cart, saved cart, quantity change and checkout all accept it', async () => {
    const id = await newProduct('purchase', 3);
    await sellOut(id);
    expect((await buy(id, { grade_a: 5 })).status).toBe(200);
    expect(await onHand(id)).toBe(5);
    expect(await flag(id)).toBe('active');

    const added = await addToCart(id, 1);
    expect(added.status).toBeLessThan(300);
    const line = added.data.items.find((i: any) => i.product_id === id);
    expect((await api('PUT', `/cart/update/${line.id}`, customer, { quantity: 2 })).status).toBe(200);
    expect((await api('POST', '/cart/sync', customer, { city_id: cityId, items: [{ product_id: id, quantity: 2, unit: 'full' }] })).status).toBe(200);
    expect((await checkout()).status).toBe(201);
    // …but never more than there is
    expect((await addToCart(id, 6)).status).toBe(400);
  });

  it("a staff member's purchase puts the item on sale when the city admin approves it, not before", async () => {
    const id = await newProduct('request', 2);
    await sellOut(id);
    const payload = {
      product_id: id, raw_weight: 4, purchase_price: 100, grade_a: 4, grade_b: 0, grade_c: 0, waste: 0,
      supplier_name: 'E2E Mandi', supplier_phone: null, bill_number: null, comment: null,
      purchased_at: new Date().toISOString(), city_id_hint: null,
    };
    // Queued the way createStockPurchase queues it for staff; entered by someone else than the approver.
    const staff = await one(`insert into users (phone, full_name, role, is_phone_verified) values ($1, 'E2E Buyer', 'admin', true) returning id`, [`+92${phone().slice(1)}`]);
    const req = await one(
      `insert into purchase_requests (city_id, product_id, payload, requested_by) values ($1, $2, $3, $4) returning id`,
      [cityId, id, JSON.stringify(payload), staff]);
    expect((await addToCart(id)).status).toBe(400);
    expect((await api('POST', `/finance/purchase-requests/${req}/approve`, owner, {}, H)).status).toBe(200);
    expect(await flag(id)).toBe('active');
    await order(id);
  });

  it('a stock correction and a quality conversion do the same; converting the last of it away sells out', async () => {
    const id = await newProduct('correct', 1);
    await sellOut(id);
    expect((await api('POST', '/admin/stock/add', owner, { product_id: id, quality: 'A', quantity: 2, note: 'e2e found' }, H)).status).toBe(200);
    expect(await flag(id)).toBe('active');
    expect((await addToCart(id)).status).toBeLessThan(300);

    const convert = (from: string, to: string, quantity: number) =>
      api('POST', '/admin/stock/convert', owner, { product_id: id, from_quality: from, to_quality: to, quantity, note: 'e2e convert' }, H);
    expect((await convert('A', 'B', 2)).status).toBe(200);
    expect(await flag(id)).toBe('out_of_stock');
    expect((await addToCart(id)).status).toBe(400);
    expect((await convert('B', 'A', 1)).status).toBe(200);
    expect(await flag(id)).toBe('active');
    expect((await addToCart(id)).status).toBeLessThan(300);
  });

  it('new stock of Quality B only does not put Quality A on sale', async () => {
    const id = await newProduct('onlyb', 1);
    await sellOut(id);
    expect((await buy(id, { grade_b: 5 })).status).toBe(200);
    expect(await flag(id)).toBe('out_of_stock');
    expect((await addToCart(id)).status).toBe(400);
    await emptyCart();
    expect((await api('POST', '/cart/add', customer, { product_id: id, quantity: 1, unit: 'full', quality: 'B', city_id: cityId })).status).toBeLessThan(300);
  });

  it('an item (or its Quality A) switched off by the office stays off when new stock is entered', async () => {
    const whole = await newProduct('off', 1);
    const onlyA = await newProduct('offa', 1);
    await sellOut(whole);
    await sellOut(onlyA);
    expect((await api('PUT', `/admin/products/${whole}`, owner, { is_active: false }, H)).status).toBe(200);
    expect((await api('PUT', `/admin/products/${onlyA}`, owner, { consumer_enabled_a: false }, H)).status).toBe(200);
    expect((await buy(whole, { grade_a: 5 })).status).toBe(200);
    expect((await buy(onlyA, { grade_a: 5 })).status).toBe(200);
    expect(await one(`select is_active from products where id = $1`, [whole])).toBe(false);
    expect(await one(`select consumer_enabled_a from products where id = $1`, [onlyA])).toBe(false);
    expect((await addToCart(whole)).status).toBe(404);
    expect((await addToCart(onlyA)).status).toBe(400);
    // switched on again by the office: it sells
    expect((await api('PUT', `/admin/products/${whole}`, owner, { is_active: true }, H)).status).toBe(200);
    await order(whole);
  });

  it('a newly copied city: every item starts with no stock and is on sale once bought', async () => {
    const source = await newProduct('copied', 9);
    const name = `Restock Town ${tag}`;
    const res = await api('POST', '/admin/cities', owner, { name, province: 'Punjab' });
    expect(res.status).toBeLessThan(300);
    newCity = res.data?.id || (await one(`select id from service_cities where name = $1`, [name]));
    expect((await api('POST', '/admin/cities/import-catalog', owner, { source_city_id: cityId, target_city_id: newCity })).status).toBeLessThan(300);
    const copy = await one(
      `select c.id from products c join products s on s.slug = c.slug where c.city_id = $1 and s.id = $2`, [newCity, source]);
    expect(copy).toBeTruthy();
    expect(await onHand(copy)).toBe(0);
    expect((await addToCart(copy, 1, newCity)).status).toBe(400);
    expect((await buy(copy, { grade_a: 5 }, { 'X-City-Id': newCity })).status).toBe(200);
    expect((await addToCart(copy, 1, newCity)).status).toBeLessThan(300);
  });

  it('items already stuck: they sell even before migration 79, which then corrects only the wrong marks', async () => {
    const stuck = await newProduct('stuck', 5);
    const empty = await newProduct('empty', 0);
    const off = await newProduct('stuckoff', 5);
    await db.query(`update products set stock_status = 'out_of_stock' where id = any($1::uuid[])`, [[stuck, empty, off]]);
    await db.query(`update products set is_active = false where id = $1`, [off]);
    await order(stuck);
    await db.query(`update products set stock_status = 'out_of_stock' where id = $1`, [stuck]);

    const sql = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'database', 'migrations', '79-restocked-products-active.sql'), 'utf8');
    for (let i = 0; i < 2; i++) await db.query(sql); // safe to run again
    expect(await flag(stuck)).toBe('active');
    expect(await flag(empty)).toBe('out_of_stock');
    expect(await one(`select is_active from products where id = $1`, [off])).toBe(false);
    expect((await addToCart(off)).status).toBe(404);
    expect((await addToCart(empty)).status).toBe(400);
  });
});
