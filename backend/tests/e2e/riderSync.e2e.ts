// ============================================================================
// REAL DATABASE — A RIDER'S PHONE SENDS AGAIN
//
// The rider app keeps a pickup / delivery / problem report until the server
// confirms it, and sends it again when the answer was lost. Against the real
// Postgres: a repeat is confirmed and books nothing twice (cash, stock,
// delivery count), a task closed by someone else is still a refusal, and a
// refused entry reaches the office once. Own port, so it boots its own app.
// ============================================================================
import path from 'path';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const PORT = process.env.E2E_RIDER_SYNC_PORT || '3990';
const BASE = `http://localhost:${PORT}`;
const OTP = '123789';
const suite = DATABASE_URL ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
const BM = path.join(__dirname, '..', '..', 'node_modules');
const AM = path.join(__dirname, '..', '..', '..', 'admin-panel');

type Res = { status: number; body: any; data: any };
async function api(method: string, url: string, token?: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  const res = await fetch(`${BASE}/api${url}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const parsed: any = await res.json().catch(() => ({}));
  return { status: res.status, body: parsed, data: parsed?.data };
}
const phone = () => `0349${String(Math.floor(1000000 + Math.random() * 8999999))}`;

suite('real database — a rider entry sent again', () => {
  const tag = Math.floor(Math.random() * 1e6);
  let db: any;
  let owner = '';
  let customer = '';
  let customerId = '';
  let address = '';
  let productId = '';
  let slotId = '';
  let cityId = '';
  let H: Record<string, string> = {};
  let r1 = { id: '', token: '' };
  let r2 = { id: '', token: '' };
  const one = async (sql: string, params: unknown[] = []) => {
    const r = await db.query(sql, params);
    return r.rows[0] ? (Object.values(r.rows[0])[0] as any) : null;
  };

  const makeRider = async (n: number) => {
    const bcrypt = require(path.join(BM, 'bcryptjs'));
    const p = phone();
    const user = await one(`insert into users (phone, full_name, role, is_phone_verified, password_hash) values ($1, $2, 'rider', true, $3) returning id`,
      [`+92${p.slice(1)}`, `Sync Rider ${n}`, bcrypt.hashSync('rider123', 4)]);
    const id = await one(`insert into riders (user_id, cnic, vehicle_type, vehicle_number, status, verification_status, city_id) values ($1, $2, 'bike', $3, 'available', 'verified', $4) returning id`,
      [user, `3520${n}${String(tag).padStart(8, '0')}`, `SYN-${tag}-${n}`, cityId]);
    const login = await api('POST', '/rider/login', null, { phone: p, password: 'rider123' });
    return { id, token: login.data.tokens.accessToken || login.data.tokens.access_token };
  };

  const taskOf = (orderId: string, riderId: string) =>
    one(`select id from rider_tasks where order_id = $1 and rider_id = $2 order by assigned_at desc limit 1`, [orderId, riderId]);
  const assign = async (orderId: string, riderId: string): Promise<string> => {
    expect((await api('PUT', `/admin/orders/${orderId}/assign-rider`, owner, { rider_id: riderId }, H)).status).toBe(200);
    return taskOf(orderId, riderId);
  };
  const orderFor = async (riderId: string): Promise<{ orderId: string; task: string }> => {
    expect((await api('POST', '/cart/add', customer, { product_id: productId, quantity: 2, unit: 'full', city_id: cityId })).status).toBeLessThan(300);
    const tomorrow = new Date(Date.now() + 29 * 3600 * 1000).toISOString().slice(0, 10);
    const placed = await api('POST', '/orders', customer, { address_id: address, city_id: cityId, time_slot_id: slotId, requested_delivery_date: tomorrow, payment_method: 'cash_on_delivery' });
    expect(placed.status).toBe(201);
    const orderId = placed.data?.id || placed.data?.order?.id;
    for (const s of ['confirmed', 'preparing', 'ready_for_pickup']) {
      expect((await api('PUT', `/admin/orders/${orderId}/status`, owner, { status: s }, H)).status).toBe(200);
    }
    return { orderId, task: await assign(orderId, riderId) };
  };
  /** Everything a second booking would change. */
  const books = async (orderId: string, rider = r1) => ({
    ...(await db.query(
      `select o.status, o.payment_status, o.paid_amount::float as paid, o.delivered_at::text, o.delivered_by::text,
              (select stock_quantity::float from products where id = $2) as stock,
              (select total_deliveries::int from riders where id = $3) as deliveries,
              (select string_agg(t.status::text || coalesce(t.completed_at::text, '') || coalesce(t.notes, ''), '|' order by t.id) from rider_tasks t where t.order_id = o.id) as tasks
         from orders o where o.id = $1`, [orderId, productId, rider.id])).rows[0],
    cashInHand: (await api('GET', '/rider/stats', rider.token)).data.payment.cashInHand,
  });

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
    customer = (await api('POST', '/auth/verify-register', null, { phone: p, code: OTP, full_name: 'Sync Buyer' })).data.tokens.accessToken;
    customerId = await one(`select id from users where phone = $1 or phone = $2`, [p, `+92${p.slice(1)}`]);
    address = (await api('POST', '/addresses', customer, { written_address: 'House 7, Street 2', area_name: 'Model Town', city: 'Gujrat', latitude: 32.57, longitude: 74.07 })).data.id;
    const cat = await one(`select id from categories order by created_at limit 1`);
    productId = await one(
      `insert into products (name_en, name_ur, slug, category_id, price, stock_quantity, city_id, is_active, unit_type)
       values ($1, $1, $2, $3, 300, 500, $4, true, 'kg') returning id`, [`Sync Aloo ${tag}`, `sync-aloo-${tag}`, cat, cityId]);
    slotId = await one(`insert into time_slots (slot_name, start_time, end_time, status, max_orders) values ($1, '00:00', '23:59', 'available', 500) returning id`, [`Sync ${tag}`]);
    r1 = await makeRider(1);
    r2 = await makeRider(2);
  });

  afterAll(async () => {
    await db?.query(`update products set is_active = false where id = $1`, [productId]).catch(() => undefined);
    await db?.query(`update time_slots set status = 'unavailable' where id = $1`, [slotId]).catch(() => undefined);
    await db?.end().catch(() => undefined);
  });

  it('a delivery sent again, one by one and all at once, is confirmed and booked once', async () => {
    const { orderId, task } = await orderFor(r1.id);
    const before = await books(orderId);
    expect((await api('PUT', `/rider/tasks/${task}/pickup`, r1.token, {})).data).toBeNull();
    expect((await api('PUT', `/rider/tasks/${task}/pickup`, r1.token, {})).data).toEqual({ alreadyDone: true });

    // the phone's timer and "Send now" at the same moment
    const burst = await Promise.all(Array.from({ length: 5 }, () => api('PUT', `/rider/tasks/${task}/deliver`, r1.token, { notes: 'guard' })));
    expect(burst.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(burst.filter((r) => r.data?.alreadyDone !== true)).toHaveLength(1);

    const after = await books(orderId);
    expect(after).toMatchObject({ status: 'delivered', payment_status: 'completed', stock: before.stock - 2, deliveries: before.deliveries + 1, delivered_by: r1.id });
    expect(after.paid).toBeGreaterThan(0);
    expect(after.cashInHand).toBeCloseTo(before.cashInHand + after.paid, 2);

    // hours later, from the queue — with other notes, and the pickup too
    expect((await api('PUT', `/rider/tasks/${task}/deliver`, r1.token, { notes: 'other' })).data).toEqual({ alreadyDone: true });
    expect((await api('PATCH', `/rider/tasks/${task}/status`, r1.token, { status: 'completed' })).data).toEqual({ alreadyDone: true });
    expect((await api('PUT', `/rider/tasks/${task}/pickup`, r1.token, {})).data).toEqual({ alreadyDone: true });
    expect(await books(orderId)).toEqual(after);

    // delivered before this version (no stamp on the task): still recognised
    await db.query(`update rider_tasks set updated_by = null where id = $1`, [task]);
    expect((await api('PUT', `/rider/tasks/${task}/deliver`, r1.token, {})).data).toEqual({ alreadyDone: true });
    // and it is nobody else's
    expect((await api('PUT', `/rider/tasks/${task}/deliver`, r2.token, {})).status).toBe(404);
    expect(await books(orderId)).toEqual(after);
  });

  it('closed by the office, or given to another rider: a real refusal, nothing is booked', async () => {
    const a = await orderFor(r1.id);
    expect((await api('PUT', `/admin/orders/${a.orderId}/status`, owner, { status: 'delivered' }, H)).status).toBe(200);
    const closed = await books(a.orderId);
    const late = await api('PUT', `/rider/tasks/${a.task}/deliver`, r1.token, {});
    expect(late).toMatchObject({ status: 409, body: { success: false, message: 'Task is already completed — the office closed it' } });
    expect(await books(a.orderId)).toEqual(closed);

    const b = await orderFor(r1.id);
    const second = await assign(b.orderId, r2.id);
    const moved = await books(b.orderId);
    expect(await api('PUT', `/rider/tasks/${b.task}/deliver`, r1.token, {})).toMatchObject({ status: 409, body: { message: 'Task is already cancelled' } });
    expect(await api('PUT', `/rider/tasks/${b.task}/pickup`, r1.token, {})).toMatchObject({ status: 409 });
    expect(await books(b.orderId)).toEqual(moved);
    expect((await api('PUT', `/rider/tasks/${second}/deliver`, r2.token, {})).status).toBe(200);
  });

  it('a problem report sent again is confirmed once; the task cannot be delivered afterwards', async () => {
    const { orderId, task } = await orderFor(r1.id);
    const first = await api('POST', `/rider/tasks/${task}/cancel`, r1.token, { reason: 'Customer not reachable' });
    expect(first.status).toBe(200);
    expect(first.data.alreadyDone).toBeUndefined();
    const once = await books(orderId);
    expect(await api('POST', `/rider/tasks/${task}/cancel`, r1.token, { reason: 'Customer not reachable (2)' })).toMatchObject({ status: 200, data: { alreadyDone: true } });
    expect(await books(orderId)).toEqual(once);
    expect((await api('PUT', `/rider/tasks/${task}/deliver`, r1.token, {})).status).toBe(409);
  });

  it('atta: wheat dropped and flour delivered twice — one step, one payment; closed by the office is refused', async () => {
    const request = async (status: string, n: number) =>
      one(`insert into atta_requests (request_number, user_id, address_id, wheat_quantity_kg, status, total_amount, payment_method) values ($1, $2, $3, 20, $4, 650, 'cash_on_delivery') returning id`,
        [`SYN-${tag}-${n}`, customerId, address, status]);
    const give = async (id: string, type: string) => {
      expect((await api('PUT', `/admin/atta-requests/${id}/assign-rider`, owner, { rider_id: r1.id, task_type: type }, H)).status).toBe(200);
      return one(`select id from rider_tasks where atta_request_id = $1 and task_type = $2 order by assigned_at desc limit 1`, [id, type]);
    };
    const put = (task: string, step: string) => api('PUT', `/rider/tasks/${task}/${step}`, r1.token, {});
    const state = async (id: string) => (await db.query(`select status, payment_status, paid_amount::float as paid, delivered_at::text, (select total_deliveries::int from riders where id = $2) as deliveries from atta_requests where id = $1`, [id, r1.id])).rows[0];

    const id = await request('pending_pickup', 1);
    const wheat = await give(id, 'atta_pickup');
    expect((await put(wheat, 'pickup')).data).toBeNull();
    expect((await put(wheat, 'pickup')).data).toEqual({ alreadyDone: true });
    expect((await put(wheat, 'deliver')).data).toBeNull();
    expect((await put(wheat, 'deliver')).data).toEqual({ alreadyDone: true });
    expect((await state(id)).status).toBe('at_mill');

    const flour = await give(id, 'atta_delivery');
    await db.query(`update atta_requests set status = 'ready_for_delivery' where id = $1`, [id]);
    const before = await state(id);
    expect((await put(flour, 'pickup')).status).toBe(200);
    expect((await put(flour, 'deliver')).data).toBeNull();
    const after = await state(id);
    expect(after).toMatchObject({ status: 'delivered', payment_status: 'completed', paid: 650, deliveries: before.deliveries + 1 });
    expect((await put(flour, 'deliver')).data).toEqual({ alreadyDone: true });
    expect(await state(id)).toEqual(after);

    const byOffice = await request('pending_pickup', 2);
    const task = await give(byOffice, 'atta_pickup');
    // what the office's status change writes (admin/orders/atta.ts)
    await db.query(`update atta_requests set status = 'at_mill' where id = $1`, [byOffice]);
    await db.query(`update rider_tasks set status = 'completed', completed_at = now(), notes = 'Closed by admin' where id = $1`, [task]);
    expect(await put(task, 'deliver')).toMatchObject({ status: 409, body: { message: 'Task is already completed — the office closed it' } });
  });

  it('a refused entry: on record once, in the task notes, and a live alert to the office', async () => {
    const { io } = require(require.resolve('socket.io-client', { paths: [AM] }));
    const heard: any[] = [];
    const socket = io(BASE, { auth: { token: owner }, transports: ['websocket'] });
    socket.on('rider:sync_issue', (d: any) => heard.push(d));
    await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject); });

    const { orderId, task } = await orderFor(r1.id);
    const number = await one(`select order_number from orders where id = $1`, [orderId]);
    await assign(orderId, r2.id);
    const refused = await api('PUT', `/rider/tasks/${task}/deliver`, r1.token, {});
    const entry = `e2e-${tag}-1`;
    const issue = { entry_id: entry, action: 'deliver', task_id: task, reference: number, reason: refused.body.message, saved_at: '2026-12-25T09:05:00.000Z', cash_amount: 600 };
    const answers = await Promise.all(Array.from({ length: 4 }, () => api('POST', '/rider/sync-issues', r1.token, issue)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 200, 201]);

    const log = (await db.query(`select action, status, error_message, new_data from audit_logs where resource = 'rider_sync_issue' and resource_id = $1`, [entry])).rows;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ status: 'failed', error_message: 'Task is already cancelled', new_data: { order_id: orderId, cash_amount: 600, action: 'deliver', reference: number } });
    const notes = await one(`select notes from rider_tasks where id = $1`, [task]);
    expect(notes.match(/Not recorded/g)).toHaveLength(1);
    expect(notes).toContain("rider's delivery of 25 Dec, 14:05 — Task is already cancelled. Cash the rider says he collected: Rs 600.");
    // the office sees it where it looks at the order
    const seen = await api('GET', `/admin/orders/${orderId}`, owner, undefined, H);
    expect(JSON.stringify(seen.data.rider_tasks)).toContain('Not recorded');

    await new Promise((r) => setTimeout(r, 500));
    expect(heard.filter((h) => h.entryId === entry)).toHaveLength(1);
    expect(heard[0]).toMatchObject({ orderNumber: number, riderName: 'Sync Rider 1', cashAmount: 600 });
    socket.disconnect();

    // a task that was never this rider's, or none at all: answered (the phone stops), nothing kept
    const none = { status: 200, data: { alreadyDone: true, recorded: false } };
    expect(await api('POST', '/rider/sync-issues', r2.token, { ...issue, entry_id: `${entry}b` })).toMatchObject(none);
    expect(await one(`select notes from rider_tasks where id = $1`, [task])).toBe(notes);
    expect(await api('POST', '/rider/sync-issues', r1.token, { entry_id: `${entry}c`, action: 'deliver', task_id: 'not-an-id', reason: 'x', reference: number })).toMatchObject(none);
    expect(await api('POST', '/rider/sync-issues', r1.token, { entry_id: `${entry}d`, action: 'deliver', reason: 'x', reference: number })).toMatchObject(none);
    expect(Number(await one(`select count(*) from audit_logs where resource = 'rider_sync_issue' and resource_id like $1`, [`${entry}%`]))).toBe(1);
    expect((await api('POST', '/rider/sync-issues', r1.token, { ...issue, action: 'steal' })).status).toBe(422);
    expect((await api('POST', '/rider/sync-issues', customer, issue)).status).toBe(403);
  });

  it('a refused entry about a cancelled order: the server\'s own order number, text the database can store', async () => {
    const { orderId, task } = await orderFor(r1.id);
    const number = await one(`select order_number from orders where id = $1`, [orderId]);
    await db.query(`update orders set status = 'cancelled' where id = $1`, [orderId]);
    await db.query(`update rider_tasks set status = 'cancelled' where id = $1`, [task]);
    const entry = `e2e-${tag}-own`;
    const sent = await api('POST', '/rider/sync-issues', r1.token, { entry_id: entry, action: 'deliver', task_id: task, reference: 'ORD-SOMEONE-ELSE', reason: 'Order\u0000\nis cancelled', cash_amount: 250 });
    expect(sent.status).toBe(201);
    const row = (await db.query(`select error_message, new_data from audit_logs where resource = 'rider_sync_issue' and resource_id = $1`, [entry])).rows[0];
    expect(row).toMatchObject({ error_message: 'Order is cancelled', new_data: { reference: number, order_id: orderId, cash_amount: 250 } });
  });

  it('one rider can fill the owner\'s log only so far in a day; the rest is answered, not kept', async () => {
    const r3 = await makeRider(3);
    const { task } = await orderFor(r3.id);
    const send = (n: number) => api('POST', '/rider/sync-issues', r3.token, { entry_id: `flood-${tag}-${n}`, action: 'pickup', task_id: task, reason: `flood ${n}` });
    const answers: Res[] = [];
    for (let from = 0; from < 50; from += 10) answers.push(...(await Promise.all(Array.from({ length: 10 }, (_, k) => send(from + k)))));
    expect(answers.filter((a) => a.status === 201)).toHaveLength(40);
    expect(answers.filter((a) => a.status === 200 && a.data.alreadyDone && a.data.recorded === false)).toHaveLength(10);
    expect(Number(await one(`select count(*) from audit_logs where resource = 'rider_sync_issue' and resource_id like $1`, [`flood-${tag}-%`]))).toBe(40);
    expect((await one(`select notes from rider_tasks where id = $1`, [task])).match(/Not recorded/g)).toHaveLength(40);
    // another rider is not held up
    const other = await orderFor(r2.id);
    expect((await api('POST', '/rider/sync-issues', r2.token, { entry_id: `flood-${tag}-r2`, action: 'pickup', task_id: other.task, reason: 'x' })).status).toBe(201);
  });
});
