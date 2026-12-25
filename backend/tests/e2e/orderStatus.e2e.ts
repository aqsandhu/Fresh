// ============================================================================
// THE STATUS LIST (real database, over HTTP) — Abdul's point 9, 25 Dec 2026.
//
// Staff change an order's status from a list, one order or many, and may skip
// steps. Checked here: skipping never skips stock, cash, slot or coupon; every
// change is written down whoever made it; cancelling, going back and
// "delivered" that never went out need a reason; packed goods above the daily
// limit and taking back "delivered" wait for a second person; goods that left
// with a rider stay on the books until they are back; and the same button
// pressed many times at once counts once.
// Also: a rider whose phone went silent is taken off duty, and a rider who
// forgot the password asks the office and gets a new one.
// ============================================================================
import path from 'path';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const PORT = process.env.E2E_ORDER_STATUS_PORT || '3991';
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
const phone = () => `0349${String(Math.floor(1000000 + Math.random() * 8999999))}`;

suite('real database — the order status list', () => {
  const tag = Math.floor(Math.random() * 1e6);
  const tomorrow = new Date(Date.now() + 29 * 3600 * 1000).toISOString().slice(0, 10);
  let db: any;
  let owner = '';
  let customer = '';
  let customerId = '';
  let address = '';
  let slotId = '';
  let cityId = '';
  let category = '';
  let H: Record<string, string> = {};
  let r1: Rider;
  let r2: Rider;
  let staff: { id: string; token: string };
  type Rider = { id: string; token: string; phone: string };

  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as any[];
  const one = async (sql: string, params: unknown[] = []) => {
    const r = await rows(sql, params);
    return r[0] ? (Object.values(r[0])[0] as any) : null;
  };
  const products: string[] = [];
  const newProduct = async (price = 300, stock = 50, extra = 'false') => {
    const id = await one(
      `insert into products (name_en, name_ur, slug, category_id, price, stock_quantity, city_id, is_active, unit_type, is_variable_weight)
       values ($1, $1, $2, $3, $4, $5, $6, true, 'kg', ${extra}) returning id`,
      [`Status ${tag}-${products.length}`, `status-${tag}-${products.length}`, category, price, stock, cityId]);
    products.push(id);
    return id as string;
  };
  const stock = async (id: string) => {
    const r = (await rows(`select stock_quantity::float as s, reserved_quantity::float as r from products where id = $1`, [id]))[0];
    return `${r.s}/${r.r}`;
  };
  /** Σ of the stock ledger for this order: 0 = nothing left for good. */
  const ledger = (orderId: string) => one(`select coalesce(sum(delta), 0)::float from stock_movements where ref_order_id = $1`, [orderId]);
  const place = async (productId: string, quantity = 2): Promise<string> => {
    await db.query(`delete from cart_items where cart_id in (select id from carts where user_id = $1)`, [customerId]);
    expect((await api('POST', '/cart/add', customer, { product_id: productId, quantity, unit: 'full', city_id: cityId })).status).toBeLessThan(300);
    const placed = await api('POST', '/orders', customer, {
      address_id: address, city_id: cityId, time_slot_id: slotId, requested_delivery_date: tomorrow, payment_method: 'cash_on_delivery',
    });
    expect(placed.status).toBe(201);
    return placed.data?.id || placed.data?.order?.id;
  };
  const move = (orderId: string, body: Record<string, unknown>, token = owner) => api('PUT', `/admin/orders/${orderId}/status`, token, body, H);
  const ok = async (orderId: string, body: Record<string, unknown>, token = owner) => {
    const r = await move(orderId, body, token);
    expect({ status: r.status, message: r.status === 200 ? '' : r.body.message }).toEqual({ status: 200, message: '' });
    return r;
  };
  const order = async (id: string) => (await rows(
    `select status, payment_status, paid_amount::float as paid, total_amount::float as total, rider_id, cash_received_by, confirmed_at is not null as c, ready_at is not null as r,
            out_for_delivery_at is not null as o, delivered_at is not null as d, cancelled_by, cancellation_reason, goods_due_since is not null as due, goods_due_outcome from orders where id = $1`, [id]))[0];
  const history = (id: string) => rows(
    `select from_status, to_status, actor_role, reason_code, cash_with, goods_returned, actor_id, approved_by, rider_id from order_status_history where order_id = $1 order by id`, [id]);
  const cashWith = async (r: Rider) => Number((await api('GET', '/rider/stats', r.token)).data.payment.cashInHand);
  const booked = () => one(`select booked_count from time_slot_bookings where time_slot_id = $1`, [slotId]);
  /** On the road with r1. */
  const onRoad = async (productId: string, quantity = 2, rider = r1) => {
    const id = await place(productId, quantity);
    await ok(id, { status: 'out_for_delivery', rider_id: rider.id });
    return id;
  };

  const makeRider = async (n: number): Promise<Rider> => {
    const bcrypt = require(path.join(BM, 'bcryptjs'));
    const p = phone();
    const user = await one(`insert into users (phone, full_name, role, is_phone_verified, password_hash) values ($1, $2, 'rider', true, $3) returning id`,
      [`+92${p.slice(1)}`, `Status Rider ${n}`, bcrypt.hashSync('rider123', 4)]);
    const id = await one(`insert into riders (user_id, cnic, vehicle_type, vehicle_number, status, verification_status, city_id) values ($1, $2, 'bike', $3, 'available', 'verified', $4) returning id`,
      [user, `3510${n}${String(tag).padStart(8, '0')}`, `STA-${tag}-${n}`, cityId]);
    const login = await api('POST', '/rider/login', null, { phone: p, password: 'rider123' });
    return { id, phone: p, token: login.data.tokens.accessToken || login.data.tokens.access_token };
  };
  const makeStaff = async (permissions: string[], city = cityId) => {
    const bcrypt = require(path.join(BM, 'bcryptjs'));
    const p = phone();
    const role = await one(`insert into admin_roles (name, city_id) values ($1, $2) returning id`, [`Status Staff ${tag}-${p}`, city]);
    for (const code of permissions) await db.query(`insert into admin_role_permissions (role_id, permission_id) select $1, id from permissions where code = $2`, [role, code]);
    const id = await one(`insert into users (phone, full_name, role, password_hash, admin_role_id, is_phone_verified) values ($1, 'Status Staff', 'admin', $2, $3, true) returning id`,
      [`+92${p.slice(1)}`, bcrypt.hashSync('Staff12345', 4), role]);
    await db.query(`insert into admins (user_id) values ($1)`, [id]);
    let s = await api('POST', '/admin/login', null, { phone: p, password: 'Staff12345' });
    if (s.data?.requires_otp) s = await api('POST', '/admin/login', null, { phone: p, password: 'Staff12345', otp: OTP });
    return { id: id as string, token: s.data.tokens.accessToken as string };
  };
  const DESK = ['orders.view', 'orders.update', 'orders.cancel', 'orders.assign_rider'];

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
    customer = (await api('POST', '/auth/verify-register', null, { phone: p, code: OTP, full_name: 'Status Buyer' })).data.tokens.accessToken;
    customerId = await one(`select id from users where phone = $1`, [`+92${p.slice(1)}`]);
    address = (await api('POST', '/addresses', customer, { written_address: 'House 3, Street 4', area_name: 'Model Town', city: 'Gujrat', latitude: 32.57, longitude: 74.07 })).data.id;
    category = await one(`insert into categories (name_en, name_ur, slug, city_id, is_active) values ($1, $1, $2, $3, true) returning id`, [`Status ${tag}`, `status-${tag}`, cityId]);
    slotId = await one(`insert into time_slots (slot_name, start_time, end_time, status, max_orders) values ($1, '00:00', '23:59', 'available', 500) returning id`, [`Status ${tag}`]);
    r1 = await makeRider(1);
    r2 = await makeRider(2);
    staff = await makeStaff(DESK);
  });

  afterAll(async () => {
    await db?.query(`update products set is_active = false where id = any($1::uuid[])`, [products]).catch(() => undefined);
    await db?.query(`update categories set is_active = false where id = $1`, [category]).catch(() => undefined);
    await db?.query(`update time_slots set status = 'unavailable' where id = $1`, [slotId]).catch(() => undefined);
    await db?.end().catch(() => undefined);
  });

  describe('skipping steps', () => {
    it('pending → ready in one go: the skipped times are filled and one change is written down', async () => {
      const id = await place(await newProduct());
      await ok(id, { status: 'ready_for_pickup' }, staff.token);
      expect(await order(id)).toMatchObject({ status: 'ready_for_pickup', c: true, r: true, o: false, d: false });
      const h = await history(id);
      expect(h.map((x) => `${x.from_status}>${x.to_status}`)).toEqual(['null>pending', 'pending>ready_for_pickup']);
      expect(h[1]).toMatchObject({ actor_id: staff.id, actor_role: 'office' });
    });

    it('straight to the rider and delivered: stock leaves once, the cash is with that rider', async () => {
      const p = await newProduct();
      const id = await place(p, 2);
      expect(await stock(p)).toBe('50/2');
      const cash = await cashWith(r1);
      await ok(id, { status: 'out_for_delivery', rider_id: r1.id }, staff.token);
      expect((await order(id)).rider_id).toBe(r1.id);
      await ok(id, { status: 'delivered' }, staff.token);
      const o = await order(id);
      expect(o).toMatchObject({ status: 'delivered', payment_status: 'completed', paid: o.total, cash_received_by: null });
      expect(await stock(p)).toBe('48/0');
      expect(await ledger(id)).toBe(-2);
      expect(await cashWith(r1)).toBe(cash + o.total);
      expect((await history(id)).pop()).toMatchObject({ to_status: 'delivered', cash_with: 'rider' });
    });

    it('delivered without ever going out needs a reason; the cash is then with the person who clicked', async () => {
      const p = await newProduct();
      const id = await place(p, 1);
      expect(await move(id, { status: 'delivered' }, staff.token)).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } });
      expect(await stock(p)).toBe('50/1');
      await ok(id, { status: 'delivered', reason_code: 'picked_up_at_shop' }, staff.token);
      expect((await order(id)).cash_received_by).toBe(staff.id);
      expect(await stock(p)).toBe('49/0');
      expect((await history(id)).pop()).toMatchObject({ reason_code: 'picked_up_at_shop', cash_with: 'office' });
    });

    it('"payment received" on an order the rider carried: the office has the cash, not the rider', async () => {
      const id = await onRoad(await newProduct());
      const cash = await cashWith(r1);
      expect((await api('PUT', `/admin/orders/${id}/payment-received`, staff.token, {}, H)).status).toBe(200);
      expect(await order(id)).toMatchObject({ status: 'delivered', cash_received_by: staff.id });
      expect(await cashWith(r1)).toBe(cash);
    });

    it('out for delivery needs a rider or a written name', async () => {
      const id = await place(await newProduct());
      expect((await move(id, { status: 'out_for_delivery' })).status).toBe(400);
      await ok(id, { status: 'out_for_delivery', reason: 'Akram from the shop takes it' });
      expect(await order(id)).toMatchObject({ status: 'out_for_delivery', rider_id: null });
    });
  });

  describe('cancel', () => {
    it('always needs a reason, and gives stock, slot and the customer’s message back', async () => {
      const p = await newProduct();
      for (const step of ['pending', 'confirmed', 'preparing']) {
        const id = await place(p, 2);
        if (step !== 'pending') await ok(id, { status: step });
        const seats = await booked();
        expect(await move(id, { status: 'cancelled' }, staff.token)).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } });
        await ok(id, { status: 'cancelled', reason_code: 'customer_asked' }, staff.token);
        expect(await stock(p)).toBe('50/0');
        expect(await booked()).toBe(seats - 1);
        const o = await order(id);
        expect(o).toMatchObject({ status: 'cancelled', cancelled_by: staff.id, due: false });
        expect(o.cancellation_reason).toBeTruthy();
        expect((await history(id)).pop()).toMatchObject({ from_status: step, to_status: 'cancelled', reason_code: 'customer_asked' });
        expect(await move(id, { status: 'confirmed', reason: 'again' })).toMatchObject({ status: 409 });
      }
    });

    it('packed goods above the day’s limit wait for a second person; nothing changes until then', async () => {
      const p = await newProduct(3000, 50);
      const id = await place(p, 2); // Rs 6,000
      await ok(id, { status: 'ready_for_pickup' }, staff.token);
      const asked = await move(id, { status: 'cancelled', reason_code: 'unreachable' }, staff.token);
      expect(asked).toMatchObject({ status: 202, data: { queued: true } });
      expect((await order(id)).status).toBe('ready_for_pickup');
      const req = await one(`select id from approval_requests where status = 'pending' and requested_by = $1 order by requested_at desc limit 1`, [staff.id]);
      expect((await api('POST', `/admin/approvals/${req}/approve`, owner, {}, H)).status).toBe(200);
      expect((await order(id)).status).toBe('cancelled');
      expect(await stock(p)).toBe('50/0');
      const h = (await history(id)).pop();
      expect(h).toMatchObject({ to_status: 'cancelled', reason_code: 'unreachable' });
      expect(h.approved_by).toBeTruthy();
    });

    it('on the road: goods not back → they stay reserved and listed until they come back', async () => {
      const p = await newProduct();
      const id = await onRoad(p, 2);
      expect(await move(id, { status: 'cancelled', reason_code: 'refused_at_door' })).toMatchObject({ status: 400, body: { code: 'GOODS_QUESTION' } });
      await ok(id, { status: 'cancelled', reason_code: 'refused_at_door', goods_returned: false });
      expect(await stock(p)).toBe('50/2');
      expect(await order(id)).toMatchObject({ status: 'cancelled', due: true, goods_due_outcome: null });
      const listed = (await api('GET', '/admin/orders?goods_due=true&limit=50', owner, undefined, H)).data;
      const row = (listed.orders ?? listed).find((x: any) => x.id === id);
      expect(row).toMatchObject({ goods_due: true, goods_due_rider_name: 'Status Rider 1' });
      expect((await api('DELETE', `/admin/orders/${id}`, owner, undefined, H)).status).toBe(409);
      const both = await Promise.all([1, 2, 3].map(() => api('POST', `/admin/orders/${id}/goods-due`, owner, { outcome: 'returned' }, H)));
      expect(both.map((x) => x.status).sort()).toEqual([200, 409, 409]);
      expect(await stock(p)).toBe('50/0');
      expect(await ledger(id)).toBe(0);
    });

    it('goods that never came back: staff need a note and a second person; then the stock is written off once', async () => {
      const p = await newProduct();
      const id = await onRoad(p, 2);
      await ok(id, { status: 'cancelled', reason_code: 'refused_at_door', goods_returned: false }, staff.token);
      expect((await api('POST', `/admin/orders/${id}/goods-due`, staff.token, { outcome: 'missing' }, H)).status).toBe(400);
      expect((await api('POST', `/admin/orders/${id}/goods-due`, staff.token, { outcome: 'missing', note: 'Rider lost the bag' }, H)).status).toBe(202);
      expect(await stock(p)).toBe('50/2');
      const req = await one(`select id from approval_requests where status = 'pending' and requested_by = $1 order by requested_at desc limit 1`, [staff.id]);
      expect((await api('POST', `/admin/approvals/${req}/approve`, owner, {}, H)).status).toBe(200);
      expect(await stock(p)).toBe('48/0');
      expect(await ledger(id)).toBe(-2);
      expect((await order(id)).goods_due_outcome).toBe('missing');
    });

    it('on the road and back: the rider’s task ends and his cash does not change', async () => {
      const p = await newProduct();
      const cash = await cashWith(r1);
      const id = await onRoad(p, 2);
      await ok(id, { status: 'cancelled', reason_code: 'unreachable', goods_returned: true });
      expect(await stock(p)).toBe('50/0');
      expect(await one(`select count(*)::int from rider_tasks where order_id = $1 and status in ('assigned', 'in_progress')`, [id])).toBe(0);
      expect(await cashWith(r1)).toBe(cash);
    });

    it('a weighed order gives back exactly what was packed (it came back wrong before)', async () => {
      const p = await newProduct(400, 50, 'true');
      const id = await place(p, 2);
      const item = await one(`select id from order_items where order_id = $1`, [id]);
      expect((await api('PUT', `/admin/orders/${id}/items/${item}/weight`, owner, { weight_kg: 2.6 }, H)).status).toBe(200);
      await ok(id, { status: 'cancelled', reason_code: 'customer_asked' });
      expect(await stock(p)).toBe('50/0');
      expect(await ledger(id)).toBe(0);
    });
  });

  it('a restaurant order can be weighed (it has no customer account; the server failed on it before)', async () => {
    const p = await newProduct(400, 50, 'true');
    const id = await place(p, 2);
    const rest = await one(`insert into restaurants (business_name, owner_name, phone, pin_hash, status, city_id, city) values ($1, 'Owner', $2, 'x', 'approved', $3, 'Gujrat') returning id`,
      [`Status Grill ${tag}`, `+92${phone().slice(1)}`, cityId]);
    await db.query(`update orders set user_id = null, restaurant_id = $2 where id = $1`, [id, rest]);
    const item = await one(`select id from order_items where order_id = $1`, [id]);
    expect((await api('PUT', `/admin/orders/${id}/items/${item}/weight`, owner, { weight_kg: 1.5 }, H)).status).toBe(200);
    expect(await order(id)).toMatchObject({ status: 'pending' });
    await ok(id, { status: 'cancelled', reason_code: 'customer_asked' });
    expect(await stock(p)).toBe('50/0');
  });

  describe('going back', () => {
    it('needs a reason; back to the shop only with the goods; a rider can be changed on the road', async () => {
      const p = await newProduct();
      const id = await place(p, 2);
      await ok(id, { status: 'ready_for_pickup' });
      expect((await move(id, { status: 'confirmed' })).status).toBe(400);
      await ok(id, { status: 'confirmed', reason_code: 'wrong_click' });
      expect(await order(id)).toMatchObject({ status: 'confirmed', r: false });
      await ok(id, { status: 'out_for_delivery', rider_id: r1.id });
      expect((await move(id, { status: 'ready_for_pickup', reason_code: 'unreachable', goods_returned: false })).status).toBe(409);
      await ok(id, { status: 'ready_for_pickup', reason_code: 'unreachable', goods_returned: true });
      expect(await order(id)).toMatchObject({ status: 'ready_for_pickup', rider_id: null, o: false });
      await ok(id, { status: 'out_for_delivery', rider_id: r2.id });
      expect(await stock(p)).toBe('50/2');
      expect((await order(id)).rider_id).toBe(r2.id);
    });

    it('taking back "delivered": stock and cash return, a second person for staff, never after the cash is handed in', async () => {
      const p = await newProduct();
      const cash = await cashWith(r1);
      const id = await onRoad(p, 2);
      await ok(id, { status: 'delivered' }, staff.token);
      expect((await move(id, { status: 'ready_for_pickup', reason_code: 'not_delivered' }, staff.token)).status).toBe(202);
      expect((await order(id)).status).toBe('delivered');
      await ok(id, { status: 'ready_for_pickup', reason_code: 'not_delivered' });
      expect(await order(id)).toMatchObject({ status: 'ready_for_pickup', payment_status: 'pending', paid: 0, rider_id: null, d: false });
      expect(await stock(p)).toBe('50/2');
      expect(await ledger(id)).toBe(0);
      expect(await cashWith(r1)).toBe(cash);
      // …and sold again properly
      await ok(id, { status: 'out_for_delivery', rider_id: r1.id });
      await ok(id, { status: 'delivered' });
      expect(await stock(p)).toBe('48/0');
      expect(await ledger(id)).toBe(-2);
      const handed = await one(`insert into rider_cash_settlements (rider_id, amount, received_by) values ($1, 1, (select id from users where role = 'super_admin' limit 1)) returning id`, [r1.id]);
      await db.query(`insert into rider_cash_settlement_orders (settlement_id, order_id, amount) values ($1, $2, 1)`, [handed, id]);
      expect(await move(id, { status: 'ready_for_pickup', reason_code: 'not_delivered' })).toMatchObject({ status: 409 });
      await db.query(`delete from rider_cash_settlement_orders where settlement_id = $1`, [handed]);
      await db.query(`delete from rider_cash_settlements where id = $1`, [handed]);
    });

    it('a delivery older than 7 days is not reopened; "refunded" is never set by hand', async () => {
      const id = await place(await newProduct(), 1);
      await ok(id, { status: 'delivered', reason_code: 'picked_up_at_shop' });
      expect((await move(id, { status: 'refunded', reason: 'x' })).status).toBe(422);
      await db.query(`update orders set delivered_at = now() - interval '8 days' where id = $1`, [id]);
      expect((await move(id, { status: 'ready_for_pickup', reason_code: 'wrong_click' })).status).toBe(409);
    });
  });

  describe('many orders together', () => {
    it('changes what can change and lists the rest with the reason', async () => {
      const p = await newProduct();
      const a = await place(p, 1);
      const b = await place(p, 1);
      const cancelled = await place(p, 1);
      await ok(cancelled, { status: 'cancelled', reason_code: 'duplicate' });
      const r = await api('PUT', '/admin/orders/bulk-status', staff.token, { order_ids: [a, b, cancelled], status: 'preparing' }, H);
      expect(r).toMatchObject({ status: 200, data: { updated: 2 } });
      expect(r.data.skipped).toHaveLength(1);
      expect(r.data.skipped[0]).toMatchObject({ id: cancelled, status: 'cancelled' });
      expect(r.data.skipped[0].reason).toMatch(/closed/);
      // never sent out → not marked delivered in a batch, even with a reason
      const d = await api('PUT', '/admin/orders/bulk-status', staff.token, { order_ids: [a], status: 'delivered', reason_code: 'office_delivery' }, H);
      expect(d.data).toMatchObject({ updated: 0 });
      expect((await order(a)).status).toBe('preparing');
      const c = await api('PUT', '/admin/orders/bulk-status', staff.token, { order_ids: [a, b], status: 'cancelled', reason_code: 'out_of_stock' }, H);
      expect(c.data.updated).toBe(2);
      expect(await stock(p)).toBe('50/0');
    });

    it('an entry that needs a second person waits by itself; the others go through', async () => {
      const small = await place(await newProduct(100), 1);
      const big = await place(await newProduct(4000), 2);
      for (const id of [small, big]) await ok(id, { status: 'ready_for_pickup' });
      const r = await api('PUT', '/admin/orders/bulk-status', staff.token, { order_ids: [small, big], status: 'cancelled', reason_code: 'unreachable' }, H);
      expect(r.data).toMatchObject({ updated: 1 });
      expect(r.data.waiting.map((w: any) => w.id)).toEqual([big]);
      const req = await one(`select id from approval_requests where status = 'pending' and requested_by = $1 order by requested_at desc limit 1`, [staff.id]);
      expect((await api('POST', `/admin/approvals/${req}/approve`, owner, {}, H)).status).toBe(200);
      expect((await order(big)).status).toBe('cancelled');
    });
  });

  describe('pressed many times at once', () => {
    it('delivered ×6 and cancel ×6: one sale, one release, one history row', async () => {
      const p = await newProduct();
      const a = await onRoad(p, 2);
      const b = await place(p, 3);
      await Promise.all([
        ...Array.from({ length: 6 }, () => move(a, { status: 'delivered' })),
        ...Array.from({ length: 6 }, () => move(b, { status: 'cancelled', reason_code: 'duplicate' })),
      ]);
      expect(await stock(p)).toBe('48/0');
      expect((await history(a)).filter((h) => h.to_status === 'delivered')).toHaveLength(1);
      expect((await history(b)).filter((h) => h.to_status === 'cancelled')).toHaveLength(1);
    });

    it('delivered and cancelled at the same moment: exactly one of them happens, and the books fit it', async () => {
      for (let i = 0; i < 4; i++) {
        const p = await newProduct();
        const id = await onRoad(p, 2);
        await Promise.all([move(id, { status: 'delivered' }), move(id, { status: 'cancelled', reason_code: 'unreachable', goods_returned: true })]);
        const s = (await order(id)).status;
        expect(['delivered', 'cancelled']).toContain(s);
        expect(await stock(p)).toBe(s === 'delivered' ? '48/0' : '50/0');
      }
    });
  });

  describe('ways round the second person (found in review, 25 Dec)', () => {
    const DEAR = 4000; // × 2 = Rs 8,000, above the day's limit
    it('packed, put back a step, then cancelled: still waits for a second person', async () => {
      const p = await newProduct(DEAR);
      const id = await place(p, 2);
      await ok(id, { status: 'ready_for_pickup' }, staff.token);
      await ok(id, { status: 'confirmed', reason_code: 'wrong_click' }, staff.token);
      expect((await move(id, { status: 'cancelled', reason_code: 'customer_asked' }, staff.token)).status).toBe(202);
      expect(await order(id)).toMatchObject({ status: 'confirmed' });
      expect(await stock(p)).toBe('50/2');
    });

    it('the restaurant address for a status has the same rules', async () => {
      const boss = await makeStaff([...DESK, 'restaurants.manage']);
      const shopOnly = await makeStaff(['restaurants.view', 'restaurants.manage']);
      const p = await newProduct(DEAR);
      const id = await place(p, 2);
      const rest = await one(`insert into restaurants (business_name, owner_name, phone, pin_hash, status, city_id, city) values ($1, 'Owner', $2, 'x', 'approved', $3, 'Gujrat') returning id`,
        [`Status Diner ${tag}`, `+92${phone().slice(1)}`, cityId]);
      await db.query(`update orders set restaurant_id = $2 where id = $1`, [id, rest]);
      const put = (body: Record<string, unknown>, token: string) => api('PUT', `/admin/restaurants/orders/${id}/status`, token, body, H);
      expect((await put({ status: 'confirmed' }, shopOnly.token)).status).toBe(403);
      expect((await put({ status: 'ready_for_pickup' }, boss.token)).status).toBe(200);
      expect(await put({ status: 'cancelled' }, boss.token)).toMatchObject({ status: 400, body: { code: 'REASON_REQUIRED' } });
      // Not a reason from the list (a word every object carries), and not text.
      expect((await put({ status: 'cancelled', reason_code: 'constructor' }, boss.token)).status).toBe(422);
      expect((await put({ status: 'cancelled', reason_code: 'other', reason: { a: 1 } as never }, boss.token)).status).toBe(422);
      expect((await put({ status: 'cancelled', reason_code: 'customer_asked' }, boss.token)).status).toBe(202);
      expect(await stock(p)).toBe('50/2');
      const req = await one(`select id from approval_requests where status = 'pending' and requested_by = $1 order by requested_at desc limit 1`, [boss.id]);
      expect((await api('POST', `/admin/approvals/${req}/approve`, owner, {}, H)).status).toBe(200);
      expect(await order(id)).toMatchObject({ status: 'cancelled' });
      expect(await stock(p)).toBe('50/0');
    });

    it('sold while the books showed an empty shelf, undone, cancelled: no stock appears from nowhere', async () => {
      const p = await newProduct();
      const id = await place(p, 2);
      await db.query(`update products set stock_quantity = 0 where id = $1`, [p]);
      await ok(id, { status: 'delivered', reason_code: 'picked_up_at_shop' });
      await ok(id, { status: 'ready_for_pickup', reason_code: 'not_delivered' });
      expect(await stock(p)).toBe('0/2');
      await ok(id, { status: 'cancelled', reason_code: 'customer_asked' });
      expect(await stock(p)).toBe('0/0');
    });

    it('a rider with the goods of a cancelled order cannot be deleted; a customer with an open order neither, and sales stay', async () => {
      const r3 = await makeRider(3);
      const p = await newProduct();
      const id = await onRoad(p, 1, r3);
      await ok(id, { status: 'cancelled', reason_code: 'refused_at_door', goods_returned: false });
      expect(await api('DELETE', `/admin/riders/${r3.id}`, owner, undefined, H)).toMatchObject({ status: 409 });
      expect((await api('POST', `/admin/orders/${id}/goods-due`, owner, { outcome: 'returned' }, H)).status).toBe(200);
      expect((await api('DELETE', `/admin/riders/${r3.id}`, owner, undefined, H)).status).toBe(200);

      const buyer = await one(`insert into users (phone, full_name, role, is_phone_verified) values ($1, 'Status Leaver', 'customer', true) returning id`, [`+92${phone().slice(1)}`]);
      const [open, sold] = [await place(p, 1), await place(p, 1)];
      await ok(sold, { status: 'delivered', reason_code: 'picked_up_at_shop' });
      await db.query(`update orders set user_id = $1 where id = any($2::uuid[])`, [buyer, [open, sold, id]]);
      const del = () => api('DELETE', `/admin/customers/${buyer}`, owner, { delete_orders: true }, H);
      expect((await del()).status).toBe(409);
      await ok(open, { status: 'cancelled', reason_code: 'duplicate' });
      expect((await del()).status).toBe(200);
      const left = await rows(`select id from orders where user_id = $1 and deleted_at is null`, [buyer]);
      expect(left.map((o) => o.id)).toEqual([sold]);
    });

    it('rider and office at the same moment: one of them wins, nobody gets a server error', async () => {
      for (let i = 0; i < 5; i++) {
        const p = await newProduct();
        const id = await onRoad(p, 2);
        const task = await one(`select id from rider_tasks where order_id = $1`, [id]);
        await api('PUT', `/rider/tasks/${task}/pickup`, r1.token, {});
        const both = await Promise.all([
          api('PUT', `/rider/tasks/${task}/deliver`, r1.token, {}),
          move(id, i % 2 ? { status: 'cancelled', reason_code: 'unreachable', goods_returned: true } : { status: 'delivered' }),
        ]);
        expect(both.map((b) => b.status).filter((x) => ![200, 409, 503].includes(x))).toEqual([]);
        const s = (await order(id)).status;
        expect(await stock(p)).toBe(s === 'delivered' ? '48/0' : '50/0');
      }
    });
  });

  describe('who may do what, and the record', () => {
    it('permissions hold however the address is written; another city’s order is not found', async () => {
      const id = await place(await newProduct());
      const noCancel = await makeStaff(['orders.view', 'orders.update']);
      const viewer = await makeStaff(['orders.view']);
      for (const url of [`/admin/orders/${id}/status`, `/admin/orders/${id}/status/`, `/ADMIN/Orders/${id}/Status`]) {
        expect([403, 404]).toContain((await api('PUT', url, viewer.token, { status: 'confirmed' }, H)).status);
      }
      expect((await move(id, { status: 'cancelled', reason_code: 'duplicate' }, noCancel.token)).status).toBe(403);
      expect((await move(id, { status: 'confirmed' }, noCancel.token)).status).toBe(200);
      const other = await one(`select id from service_cities where id <> $1 limit 1`, [cityId]);
      if (other) {
        const away = await makeStaff(DESK, other);
        expect((await api('PUT', `/admin/orders/${id}/status`, away.token, { status: 'preparing' }, { 'X-City-Id': other })).status).toBe(404);
      }
      expect((await order(id)).status).toBe('confirmed');
    });

    it('customer and rider changes are recorded too, and the record cannot be rewritten', async () => {
      const p = await newProduct();
      const a = await place(p, 1);
      expect((await api('PUT', `/orders/${a}/cancel`, customer, { reason: 'Changed my mind' })).status).toBe(200);
      expect((await history(a)).pop()).toMatchObject({ to_status: 'cancelled', actor_role: 'customer', actor_id: customerId });
      const b = await onRoad(p, 1);
      const task = await one(`select id from rider_tasks where order_id = $1`, [b]);
      await api('PUT', `/rider/tasks/${task}/pickup`, r1.token, {});
      expect((await api('PUT', `/rider/tasks/${task}/deliver`, r1.token, {})).status).toBe(200);
      expect((await history(b)).pop()).toMatchObject({ to_status: 'delivered', actor_role: 'rider', cash_with: 'rider', rider_id: r1.id });
      await expect(db.query(`update order_status_history set to_status = 'pending' where order_id = $1`, [b])).rejects.toThrow(/cannot be changed/);
      await expect(db.query(`update order_status_history set actor_id = $2 where order_id = $1 and actor_id is not null`, [b, customerId])).rejects.toThrow(/cannot be changed/);
      const seen = (await api('GET', `/admin/orders/${b}`, owner, undefined, H)).data;
      expect((seen.order ?? seen).status_history.pop()).toMatchObject({ to_status: 'delivered', actor_role: 'rider' });
    });

    it('an atta request’s status can be changed (the server failed on every one before)', async () => {
      const id = await one(
        `insert into atta_requests (request_number, user_id, address_id, wheat_quantity_kg, status)
         values ($1, $2, $3, 10, 'pending_pickup') returning id`, [`ATS${tag}`, customerId, address]);
      const r = await api('PUT', `/admin/atta-requests/${id}/status`, owner, { status: 'picked_up' }, H);
      expect(r.status).toBe(200);
      expect(await one(`select status from atta_requests where id = $1`, [id])).toBe('picked_up');
    });
  });

  describe('riders', () => {
    it('a phone that promised its position and went silent ends the duty; an old app version is left alone', async () => {
      const { endDutyOfSilentRiders } = await import('../../src/utils/riderSilence');
      expect((await api('PUT', '/rider/status', r2.token, { status: 'available', heartbeat: true })).status).toBe(200);
      await endDutyOfSilentRiders();
      expect(await one(`select status from riders where id = $1`, [r2.id])).not.toBe('offline');
      await db.query(`update riders set location_heartbeat_since = now() - interval '30 minutes', location_updated_at = now() - interval '25 minutes' where id = $1`, [r2.id]);
      await db.query(`update riders set status = 'available', location_heartbeat_since = null, location_updated_at = now() - interval '3 hours' where id = $1`, [r1.id]);
      // indoors: no usable position, but the phone says it is there
      const pinAt = await one(`select location_updated_at::text from riders where id = $1`, [r2.id]);
      expect((await api('PUT', '/rider/location/alive', r2.token, {})).status).toBe(200);
      await endDutyOfSilentRiders();
      expect(await one(`select status from riders where id = $1`, [r2.id])).not.toBe('offline');
      expect(await one(`select location_updated_at::text from riders where id = $1`, [r2.id])).toBe(pinAt);
      await db.query(`update riders set location_heartbeat_since = now() - interval '30 minutes' where id = $1`, [r2.id]);
      await endDutyOfSilentRiders();
      expect(await one(`select status from riders where id = $1`, [r2.id])).toBe('offline');
      expect(await one(`select status from riders where id = $1`, [r1.id])).toBe('available');
    });

    it('forgot the password: the office is told once, sets a new one, and only that one works', async () => {
      const ask = (p: string) => api('POST', '/rider/forgot-password/request', null, { phone: p });
      const known = await ask(r2.phone);
      const unknown = await ask(phone());
      expect(known.status).toBe(200);
      expect(unknown).toMatchObject({ status: 200, body: { message: known.body.message } }); // tells a stranger nothing
      const at = await one(`select password_reset_requested_at::text from riders where id = $1`, [r2.id]);
      expect(at).toBeTruthy();
      await ask(r2.phone);
      expect(await one(`select password_reset_requested_at::text from riders where id = $1`, [r2.id])).toBe(at);
      const listed = (await api('GET', '/admin/riders?limit=500', owner, undefined, H)).data;
      expect((listed.riders ?? listed).find((r: any) => r.id === r2.id).password_reset_requested_at).toBeTruthy();
      // the request itself changes nothing: the old password still works
      const login = (password: string) => api('POST', '/rider/login', null, { phone: r2.phone, password });
      expect((await login('rider123')).status).toBe(200);
      for (let i = 0; i < 5; i++) await login('guess-again');
      await db.query('DELETE FROM rate_limit_hits').catch(() => undefined);

      expect((await api('PUT', `/admin/riders/${r2.id}`, staff.token, { password: 'mango4729' }, H)).status).toBe(403);
      expect((await api('PUT', `/admin/riders/${r2.id}`, owner, { password: 'mango4729' }, H)).status).toBe(200);
      expect(await one(`select password_reset_requested_at from riders where id = $1`, [r2.id])).toBeNull();
      expect((await login('mango4729')).status).toBe(200); // the lock from the wrong guesses is gone too
      expect((await login('rider123')).status).toBe(401);
    });
  });
});
