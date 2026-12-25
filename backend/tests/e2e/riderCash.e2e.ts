// ============================================================================
// REAL DATABASE — A RIDER HANDS CASH TO THE OFFICE
//
// The rider writes how much he handed in, the admin enters how much was
// received. Against the real Postgres: what he owes afterwards is always owed
// before − RECEIVED, to the paisa, through any order of partial hand-overs; the
// same send / press twice, or two admins at once, never counts twice; and every
// report that reads the settlement tables says the same number.
// Own port, so it boots its own app.
// ============================================================================
import path from 'path';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const PORT = process.env.E2E_RIDER_CASH_PORT || '3989';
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
const intl = (p: string) => `+92${p.slice(1)}`;

suite('real database — rider cash hand-in', () => {
  const tag = Math.floor(Math.random() * 1e6);
  const PASS = 'Admin12345';
  let db: any;
  let owner = '';
  let cityId = '';
  let otherCity = '';
  let customerId = '';
  let address = '';
  let H: Record<string, string> = {};
  let seq = 0;
  type Rider = { id: string; userId: string; token: string; name: string };
  type Admin = { id: string; token: string; name: string };
  let boss: Admin;
  let clerk: Admin;
  let viewer: Admin;
  let stranger: Admin;

  const one = async (sql: string, params: unknown[] = []) => {
    const r = await db.query(sql, params);
    return r.rows[0] ? (Object.values(r.rows[0])[0] as any) : null;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as any[];
  const hash = (p: string) => require(path.join(BM, 'bcryptjs')).hashSync(p, 4);

  const makeRider = async (): Promise<Rider> => {
    const n = ++seq;
    const p = phone();
    const name = `Cash Rider ${tag}-${n}`;
    const userId = await one(`insert into users (phone, full_name, role, is_phone_verified, password_hash) values ($1, $2, 'rider', true, $3) returning id`, [intl(p), name, hash('rider123')]);
    const id = await one(`insert into riders (user_id, cnic, vehicle_type, vehicle_number, status, verification_status, city_id) values ($1, $2, 'bike', $3, 'available', 'verified', $4) returning id`,
      [userId, `36${String(n).padStart(2, '0')}-${tag}`, `CSH-${tag}-${n}`, cityId]);
    const login = await api('POST', '/rider/login', null, { phone: p, password: 'rider123' });
    return { id, userId, name, token: login.data.tokens.accessToken || login.data.tokens.access_token };
  };
  const signIn = async (p: string, password: string): Promise<string> => {
    let s = await api('POST', '/admin/login', null, { phone: p, password });
    if (s.data?.requires_otp) s = await api('POST', '/admin/login', null, { phone: p, password, otp: OTP });
    if (!s.data?.tokens) throw new Error(`admin sign-in failed: ${s.status} ${JSON.stringify(s.body)}`);
    return s.data.tokens.accessToken;
  };
  const makeAdmin = async (label: string, city: string, codes: string[] | null): Promise<Admin> => {
    const role = await one(`insert into admin_roles (name, city_id) values ($1, $2) returning id`, [`${label} ${tag}`, city]);
    await db.query(`insert into admin_role_permissions (role_id, permission_id) select $1, id from permissions where $2::text[] is null or code = any($2)`, [role, codes]);
    const p = phone();
    const name = `${label} ${tag}`;
    const id = await one(`insert into users (phone, full_name, role, password_hash, admin_role_id, is_phone_verified) values ($1, $2, 'admin', $3, $4, true) returning id`, [intl(p), name, hash(PASS), role]);
    await db.query(`insert into admins (user_id) values ($1)`, [id]);
    return { id, name, token: await signIn(p, PASS) };
  };

  /** A delivered cash order: `paid` collected, `pay` the rider keeps, `hoursAgo` its age. */
  const delivered = async (r: Rider, paid: number, pay: number, hoursAgo = 1): Promise<string> =>
    one(
      `insert into orders (order_number, user_id, address_id, status, subtotal, delivery_charge, total_amount, paid_amount, payment_method, payment_status,
                           delivery_address_snapshot, city_id, rider_id, rider_delivery_charge, delivered_at, placed_at)
       values ($1, $2, $3, 'delivered', $4, 0, $4, $4, 'cash_on_delivery', 'completed', '{}', $5, $6, $7, now() - make_interval(hours => $8), now() - make_interval(hours => $8)) returning id`,
      [`CSH-${tag}-${++seq}`, customerId, address, paid, cityId, r.id, pay, hoursAgo]);
  const atta = async (r: Rider, paid: number, hoursAgo = 1): Promise<string> =>
    one(
      `insert into atta_requests (request_number, user_id, address_id, wheat_quantity_kg, status, total_amount, paid_amount, payment_status, payment_method, collected_by_rider_id, delivered_at)
       values ($1, $2, $3, 20, 'delivered', $4, $4, 'completed', 'cash_on_delivery', $5, now() - make_interval(hours => $6)) returning id`,
      [`CSA-${tag}-${++seq}`, customerId, address, paid, r.id, hoursAgo]);

  const pay = async (r: Rider) => (await api('GET', '/rider/stats', r.token)).data.payment;
  const owes = async (r: Rider): Promise<number> => (await pay(r)).paymentPending;
  const cash = async (r: Rider) => (await api('GET', '/rider/cash-hand-ins', r.token)).data;
  const ref = () => `ref-${tag}-${++seq}`;
  const declare = (r: Rider, amount: number, extra: Record<string, unknown> = {}) =>
    api('POST', '/rider/cash-hand-ins', r.token, { client_ref: ref(), amount, ...extra });
  const receive = async (r: Rider, body: Record<string, unknown>, admin = clerk) => {
    const expected = 'expected_owed' in body ? {} : { expected_owed: await owes(r) };
    return api('POST', `/admin/riders/${r.id}/cash-settlements/receive`, admin.token, { password: PASS, ...expected, ...body });
  };

  /** The books of one rider hold together: nothing appears or disappears. */
  const booksHold = async (r: Rider) => {
    const p = await pay(r);
    // collected = what he may keep + what the office got + what he still owes
    expect(p.totalCollected).toBeCloseTo(p.codEarned + p.totalSettled + p.paymentPending, 2);
    expect(p.cashInHand).toBeCloseTo(p.unsettledEarned + p.paymentPending, 2);
    const off = await rows(
      `select s.id from rider_cash_settlements s where s.rider_id = $1 and s.amount <>
         coalesce((select sum(amount) from rider_cash_settlement_orders where settlement_id = s.id), 0)
       + coalesce((select sum(amount) from rider_cash_settlement_atta where settlement_id = s.id), 0)`, [r.id]);
    expect(off).toEqual([]);
    // the same number everywhere it is shown
    expect((await cash(r)).owed).toBe(p.paymentPending);
    expect((await api('GET', `/admin/riders/${r.id}/stats`, clerk.token)).data.payment.paymentPending).toBe(p.paymentPending);
    return p;
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL, DB_SSL: 'false', PORT, NODE_ENV: 'development',
      JWT_SECRET: process.env.JWT_SECRET || 'e'.repeat(64),
      JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || 'f'.repeat(64),
      ADMIN_PHONE: '03001112222', ADMIN_PASSWORD: PASS,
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
    otherCity = await one(`select id from service_cities where id <> $1 limit 1`, [cityId])
      ?? await one(`insert into service_cities (name, province) values ($1, 'Punjab') returning id`, [`Cash City ${tag}`]);
    H = { 'X-City-Id': cityId };
    owner = await signIn('03001112222', PASS);

    const p = phone();
    customerId = await one(`insert into users (phone, full_name, role, is_phone_verified) values ($1, 'Cash Buyer', 'customer', true) returning id`, [intl(p)]);
    address = await one(`insert into addresses (user_id, written_address, city, location) values ($1, 'House 1', 'Gujrat', ST_SetSRID(ST_MakePoint(74.07, 32.57), 4326)) returning id`, [customerId]);
    boss = await makeAdmin('Cash Boss', cityId, null);
    clerk = await makeAdmin('Cash Clerk', cityId, null);
    viewer = await makeAdmin('Cash Viewer', cityId, ['riders.view', 'riders.manage']);
    stranger = await makeAdmin('Other City', otherCity, null);
  });

  afterAll(async () => {
    await db?.end().catch(() => undefined);
  });

  it('exact: declared = received = owed — nothing left, both sides see it', async () => {
    const r = await makeRider();
    await delivered(r, 1050, 80, 30);
    await atta(r, 250, 20);
    expect(await owes(r)).toBe(1220);

    const sent = await declare(r, 1220, { note: 'morning round' });
    expect(sent).toMatchObject({ status: 201, data: { status: 'waiting', declared: 1220, already_done: false } });
    expect(await owes(r)).toBe(1220); // a declaration alone changes nothing

    // the office: badge, list, the rider's own page
    expect((await api('GET', '/admin/badge-counts', clerk.token)).data.riderCashHandIns).toBeGreaterThanOrEqual(1);
    expect((await api('GET', '/admin/riders/cash-hand-ins', clerk.token)).data).toContainEqual(
      expect.objectContaining({ rider_id: r.id, rider_name: r.name, declared_amount: 1220, note: 'morning round' }));
    expect((await api('GET', `/admin/riders/${r.id}/cash-hand-ins`, clerk.token)).data).toMatchObject({ supported: true, owed: 1220, deliveries: 2, waiting: { declared: 1220 } });

    // without the hand-in nobody receives past it
    expect(await receive(r, {})).toMatchObject({ status: 409 });
    expect(await receive(r, { password: 'wrong', hand_in_id: sent.data.id, amount: 1220 })).toMatchObject({ status: 400, body: { message: 'Incorrect password.' } });

    const got = await receive(r, { hand_in_id: sent.data.id, amount: 1220 });
    expect(got).toMatchObject({ status: 200, data: { amount: 1220, orders: 1, atta: 1, declared: 1220, difference: 0, still_owed: 0 } });
    expect((await booksHold(r)).paymentPending).toBe(0);
    const seen = await cash(r);
    expect(seen).toMatchObject({ owed: 0, deliveries: 0, oldest_at: null, waiting: null });
    expect(seen.history).toEqual([expect.objectContaining({
      status: 'received', declared: 1220, received: 1220, difference: 0, still_owed: 0, received_by_name: clerk.name, rider_note: 'morning round',
    })]);
    expect((await api('GET', `/admin/riders/${r.id}/cash-hand-ins`, clerk.token)).data.history).toEqual(seen.history);
    expect(await one(`select count(*)::int from audit_logs where resource = 'rider_cash' and new_data->>'rider_id' = $1`, [r.id])).toBe(0);
  });

  it('short: the rest stays owed with its age; the difference is told to the rider and recorded for the owner', async () => {
    const r = await makeRider();
    const old = await delivered(r, 1000, 0, 72);
    await delivered(r, 500, 0, 2);
    const { io } = require(require.resolve('socket.io-client', { paths: [AM] }));
    const heard: any[] = [];
    const office: any[] = [];
    const phoneSocket = io(BASE, { auth: { token: r.token }, transports: ['websocket'] });
    const officeSocket = io(BASE, { auth: { token: clerk.token }, transports: ['websocket'] });
    phoneSocket.on('rider:cash_received', (d: any) => heard.push(d));
    officeSocket.on('rider:cash_hand_in', (d: any) => office.push(d));
    await Promise.all([phoneSocket, officeSocket].map((s) => new Promise((ok, no) => { s.on('connect', ok); s.on('connect_error', no); })));

    const sent = await declare(r, 1500);
    // received less than declared: a reason is required
    expect(await receive(r, { hand_in_id: sent.data.id, amount: 900 })).toMatchObject({ status: 400, body: { message: expect.stringContaining('note') } });
    expect(await owes(r)).toBe(1500);
    const got = await receive(r, { hand_in_id: sent.data.id, amount: 900, note: 'counted twice, 600 missing' });
    expect(got).toMatchObject({ status: 200, data: { amount: 900, declared: 1500, difference: -600, still_owed: 600 } });

    expect((await booksHold(r)).paymentPending).toBe(600); // never 0, never 1500
    // oldest first: the 3-day-old delivery still owes 100 and keeps its age
    const open = await rows(`select order_id, amount::float, closes from rider_cash_settlement_orders where settlement_id = $1`, [got.data.id]);
    expect(open).toEqual([{ order_id: old, amount: 900, closes: false }]);
    const mine = await cash(r);
    expect((Date.now() - Date.parse(mine.oldest_at)) / 3600e3).toBeCloseTo(72, 0);
    expect(mine.history[0]).toMatchObject({ status: 'received_with_difference', declared: 1500, received: 900, difference: -600, still_owed: 600, office_note: 'counted twice, 600 missing' });

    await new Promise((ok) => setTimeout(ok, 400));
    expect(office).toHaveLength(1);
    expect(office[0]).toMatchObject({ riderName: r.name, declared: 1500, message: `${r.name} says he handed in Rs 1,500` });
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ declared: 1500, amount: 900, difference: -600, stillOwed: 600 });
    expect(heard[0].message).toBe('You declared Rs 1,500, office received Rs 900, difference Rs 600 less. You still owe Rs 600.');
    phoneSocket.disconnect();
    officeSocket.disconnect();

    const log = await rows(`select action, admin_id, error_message, new_data from audit_logs where resource = 'rider_cash' and new_data->>'rider_id' = $1`, [r.id]);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: 'Rider cash differs', admin_id: clerk.id, new_data: { declared: 1500, received: 900, difference: -600, note: 'counted twice, 600 missing' } });
    const read = await api('GET', '/admin/audit-logs?days=1&resource=rider_cash', owner);
    expect(JSON.stringify(read.data)).toContain('counted twice, 600 missing');

    // the rest is handed over later — the old delivery is closed only now
    expect(await receive(r, { amount: 600 })).toMatchObject({ status: 200, data: { amount: 600, orders: 2, declared: null, difference: null, still_owed: 0 } });
    expect((await booksHold(r)).totalSettled).toBe(1500);
  });

  it('declared less than owed, received as declared: no dispute, a note for the rest', async () => {
    const r = await makeRider();
    await delivered(r, 800, 0);
    const sent = await declare(r, 300);
    expect((await receive(r, { hand_in_id: sent.data.id, amount: 300 })).status).toBe(400);
    expect(await receive(r, { hand_in_id: sent.data.id, amount: 300, note: 'rest tomorrow' })).toMatchObject({ status: 200, data: { difference: 0, still_owed: 500 } });
    expect((await cash(r)).history[0]).toMatchObject({ status: 'received', difference: 0, still_owed: 500 });
    expect((await booksHold(r)).paymentPending).toBe(500);
  });

  it('over: more than the books say is refused on both sides, and nothing is booked', async () => {
    const r = await makeRider();
    await delivered(r, 400, 50);
    expect(await declare(r, 351)).toMatchObject({ status: 409, body: { message: 'You owe Rs 350. You cannot hand in more than that.' } });
    const sent = await declare(r, 200);
    // received more than declared (but not more than owed) is fine — with a note
    expect((await receive(r, { hand_in_id: sent.data.id, amount: 351, note: 'extra note' })).body.message).toContain('Give the extra Rs 1 back');
    expect((await booksHold(r)).paymentPending).toBe(350);
    expect(await receive(r, { hand_in_id: sent.data.id, amount: 350, note: 'gave all after all' })).toMatchObject({ status: 200, data: { difference: 150, still_owed: 0 } });
    expect((await cash(r)).history[0]).toMatchObject({ status: 'received_with_difference', difference: 150 });
    expect((await booksHold(r)).paymentPending).toBe(0);
    expect(await declare(r, 10)).toMatchObject({ status: 409, body: { message: 'You have no cash to hand in.' } });
  });

  it('many partials over orders and atta add up to the paisa', async () => {
    const r = await makeRider();
    const parts = [[333.33, 10.1], [0.7, 0], [1249.99, 60], [50, 80], [77.77, 7.77]] as const; // one with more pay than cash
    for (const [i, [paid, own]] of parts.entries()) await delivered(r, paid, own, 100 - i * 10);
    await atta(r, 650.45, 75);
    await atta(r, 0.1, 5);
    const due = 323.23 + 0.7 + 1189.99 + 0 + 70 + 650.45 + 0.1;
    let left = Math.round(due * 100);
    expect(await owes(r)).toBe(left / 100);

    for (const amount of [0.01, 322.99, 0.93, 1000.33, 650.44, 99.99]) {
      expect(await receive(r, { amount, note: 'part' })).toMatchObject({ status: 200, data: { amount } });
      left -= Math.round(amount * 100);
      expect(await owes(r)).toBe(left / 100);
    }
    await delivered(r, 120.5, 20.25); // work goes on between hand-overs
    left += 10025;
    expect(await receive(r, { amount: left / 100 })).toMatchObject({ status: 200, data: { still_owed: 0 } });
    const p = await pay(r);
    expect(p).toMatchObject({ paymentPending: 0, pendingOrders: 0, pendingAtta: 0, cashInHand: 0, unsettledEarned: 0 });
    expect(p.totalSettled).toBeCloseTo(due + 100.25, 2);
    expect(await one(`select count(*)::int from rider_cash_settlements s where s.rider_id = $1 and s.amount <>
        coalesce((select sum(amount) from rider_cash_settlement_orders where settlement_id = s.id), 0)
      + coalesce((select sum(amount) from rider_cash_settlement_atta where settlement_id = s.id), 0)`, [r.id])).toBe(0);
    // every delivery is closed exactly once and got exactly what it owed
    expect(await rows(
      `select o.id from orders o left join rider_cash_settlement_orders l on l.order_id = o.id where o.rider_id = $1
        group by o.id having count(*) filter (where l.closes) <> 1 or sum(l.amount) <> greatest(o.paid_amount - o.rider_delivery_charge, 0)`, [r.id])).toEqual([]);
  });

  it('without a declaration, as before: everything at once, or a counted amount', async () => {
    const r = await makeRider();
    await delivered(r, 900, 100);
    // the old call: only a password
    expect(await api('POST', `/admin/riders/${r.id}/cash-settlements/receive`, clerk.token, { password: PASS })).toMatchObject({ status: 200, data: { amount: 800, orders: 1 } });
    expect(await receive(r, {})).toMatchObject({ status: 400, body: { message: 'No COD cash is due from this rider.' } });
    await delivered(r, 500, 0);
    expect(await receive(r, { amount: 200 })).toMatchObject({ status: 400 }); // needs a note
    expect(await receive(r, { amount: 200, note: 'short today', expected_owed: '' })).toMatchObject({ status: 400 }); // which balance?
    for (const bad of [0, -5, 'abc', 1.234, 1e12]) expect(await receive(r, { amount: bad, note: 'bad amount' })).toMatchObject({ status: 400 });
    expect(await receive(r, { amount: 200, note: 'short today' })).toMatchObject({ status: 200, data: { still_owed: 300, declared: null } });
    expect((await cash(r)).history[0]).toMatchObject({ hand_in_id: null, declared: null, difference: null, received: 200, still_owed: 300 });
    await booksHold(r);
  });

  it('the rider sends twice, five at once, and with a second hand-in: one is waiting', async () => {
    const r = await makeRider();
    await delivered(r, 700, 0);
    const body = { client_ref: ref(), amount: 700 };
    const burst = await Promise.all(Array.from({ length: 5 }, () => api('POST', '/rider/cash-hand-ins', r.token, body)));
    expect(burst.map((x) => x.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(burst.map((x) => x.data.id)).size).toBe(1);
    const others = await Promise.all([declare(r, 100), declare(r, 200)]);
    expect(others.map((x) => x.status)).toEqual([409, 409]);
    expect(await one(`select count(*)::int from rider_cash_hand_ins where rider_id = $1`, [r.id])).toBe(1);
    // the lost answer arrives after the office is done: still the same hand-in, not a new one
    await receive(r, { hand_in_id: burst[0].data.id, amount: 700 });
    expect(await api('POST', '/rider/cash-hand-ins', r.token, body)).toMatchObject({ status: 200, data: { already_done: true, status: 'received' } });
    expect(await one(`select count(*)::int from rider_cash_hand_ins where rider_id = $1`, [r.id])).toBe(1);

    // two different first hand-ins at the same moment
    await delivered(r, 60, 0);
    const race = await Promise.all([declare(r, 60), declare(r, 60), declare(r, 60)]);
    expect(race.map((x) => x.status).sort()).toEqual([201, 409, 409]);
    expect((await api('POST', '/rider/cash-hand-ins', r.token, { client_ref: 'x', amount: 5 })).status).toBe(400);
    expect((await api('POST', '/rider/cash-hand-ins', r.token, { client_ref: ref(), amount: 0 })).status).toBe(400);
  });

  it('two admins confirm at the same moment: counted once — with a hand-in, a part without one, and one admin pressing twice', async () => {
    const r = await makeRider();
    await delivered(r, 1000, 0, 5);
    await delivered(r, 1000, 0, 4);
    const sent = await declare(r, 2000);
    const both = await Promise.all([boss, clerk, boss, clerk].map((a) => receive(r, { hand_in_id: sent.data.id, amount: 500, note: 'half', expected_owed: 2000 }, a)));
    expect(both.map((x) => x.status).sort()).toEqual([200, 409, 409, 409]);
    expect(both.find((x) => x.status === 409)?.body.message).toMatch(/already received by Cash (Boss|Clerk)/);
    expect((await booksHold(r)).paymentPending).toBe(1500);

    // no hand-in, both counted the same 500: the second sees that the balance moved
    const part = await Promise.all([boss, clerk].map((a) => receive(r, { amount: 500, note: 'half', expected_owed: 1500 }, a)));
    expect(part.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(part.find((x) => x.status === 409)?.body.message).toContain('the books now say Rs 1,000');
    expect((await booksHold(r)).paymentPending).toBe(1000);

    // the same dialog sent again (lost answer): the same receipt
    const once = { amount: 400, note: 'part', expected_owed: 1000, request_id: ref() };
    const twice = await Promise.all([receive(r, once), receive(r, once), receive(r, once)]);
    expect(twice.map((x) => x.status)).toEqual([200, 200, 200]);
    expect(new Set(twice.map((x) => x.data.id)).size).toBe(1);
    expect((await booksHold(r)).paymentPending).toBe(600);
    expect(await one(`select count(*)::int from rider_cash_settlements where rider_id = $1`, [r.id])).toBe(3);
    // everything, by both at once
    const all = await Promise.all([boss, clerk].map((a) => api('POST', `/admin/riders/${r.id}/cash-settlements/receive`, a.token, { password: PASS })));
    expect(all.map((x) => x.status).sort()).toEqual([200, 400]);
    expect((await booksHold(r)).paymentPending).toBe(0);
  });

  it('a delivery booked while the admin counts: he is told, nothing is guessed', async () => {
    const r = await makeRider();
    await delivered(r, 300, 0);
    const sent = await declare(r, 300);
    await delivered(r, 200, 0);
    expect(await receive(r, { hand_in_id: sent.data.id, amount: 300, expected_owed: 300 })).toMatchObject({ status: 409, body: { message: expect.stringContaining('Rs 500') } });
    expect(await receive(r, { hand_in_id: sent.data.id, amount: 300, note: 'last delivery came in late' })).toMatchObject({ status: 200, data: { difference: 0, still_owed: 200 } });
    await booksHold(r);
  });

  it('reject and cancel leave the balance alone; each can happen once', async () => {
    const r = await makeRider();
    await delivered(r, 640, 40);
    const first = (await declare(r, 600)).data.id;
    const reject = (id: string, body: Record<string, unknown>, a = clerk) => api('POST', `/admin/riders/${r.id}/cash-hand-ins/${id}/reject`, a.token, { password: PASS, ...body });
    expect(await reject(first, {})).toMatchObject({ status: 400 });
    expect(await reject(first, { reason: 'no cash given', password: 'nope' })).toMatchObject({ status: 400 });
    expect(await reject(first, { reason: 'no cash given' })).toMatchObject({ status: 200, data: { status: 'rejected' } });
    expect(await reject(first, { reason: 'no cash given' }, boss)).toMatchObject({ status: 409 });
    expect(await receive(r, { hand_in_id: first, amount: 600 })).toMatchObject({ status: 409, body: { message: `This hand-in was already rejected by ${clerk.name}.` } });
    expect((await booksHold(r)).paymentPending).toBe(600);
    expect((await cash(r)).history[0]).toMatchObject({ status: 'rejected', declared: 600, received: null, office_note: 'no cash given', received_by_name: clerk.name });
    expect(await one(`select action from audit_logs where resource = 'rider_cash' and resource_id = $1`, [first])).toBe('Rider cash hand-in rejected');

    const second = (await declare(r, 600)).data.id;
    const other = await makeRider();
    expect((await api('POST', `/rider/cash-hand-ins/${second}/cancel`, other.token)).status).toBe(404); // not his
    expect(await api('POST', `/rider/cash-hand-ins/${second}/cancel`, r.token)).toMatchObject({ status: 200, data: { status: 'cancelled' } });
    expect((await api('POST', `/rider/cash-hand-ins/${second}/cancel`, r.token)).status).toBe(200); // sent again
    expect(await receive(r, { hand_in_id: second, amount: 600 })).toMatchObject({ status: 409, body: { message: 'The rider cancelled this hand-in.' } });

    // cancel and confirm at the same moment: exactly one wins
    const third = (await declare(r, 600)).data.id;
    const [c, g] = await Promise.all([api('POST', `/rider/cash-hand-ins/${third}/cancel`, r.token), receive(r, { hand_in_id: third, amount: 600 })]);
    expect([c.status, g.status].sort()).toEqual([200, 409]);
    expect((await booksHold(r)).paymentPending).toBe(g.status === 200 ? 0 : 600);
  });

  it('city, permission, and nobody receives his own cash', async () => {
    const r = await makeRider();
    await delivered(r, 500, 0);
    const sent = (await declare(r, 500)).data.id;
    const body = { hand_in_id: sent, amount: 500, expected_owed: 500 };
    for (const call of [
      receive(r, body, stranger),
      api('POST', `/admin/riders/${r.id}/cash-hand-ins/${sent}/reject`, stranger.token, { password: PASS, reason: 'not mine' }),
      api('GET', `/admin/riders/${r.id}/cash-hand-ins`, stranger.token),
    ]) expect((await call).status).toBe(404);
    expect(JSON.stringify((await api('GET', '/admin/riders/cash-hand-ins', stranger.token)).data)).not.toContain(r.id);
    expect((await api('GET', '/admin/badge-counts', viewer.token)).data.riderCashHandIns).toBe(0);
    expect((await receive(r, body, viewer)).status).toBe(403);
    expect((await api('POST', `/admin/riders/${r.id}/cash-hand-ins/${sent}/reject`, viewer.token, { password: PASS, reason: 'not mine' })).status).toBe(403);
    expect((await api('POST', `/admin/riders/${r.id}/cash-settlements/receive`, r.token, { password: 'rider123', ...body })).status).toBe(403);
    expect((await api('GET', `/admin/riders/${r.id}/cash-hand-ins`, viewer.token)).status).toBe(200);

    // an admin account that is also this rider
    await db.query(`update riders set user_id = $1 where id = $2`, [boss.id, r.id]);
    expect(await receive(r, body, boss)).toMatchObject({ status: 403, body: { message: expect.stringContaining('your own cash') } });
    expect((await api('POST', `/admin/riders/${r.id}/cash-hand-ins/${sent}/reject`, boss.token, { password: PASS, reason: 'mine' })).status).toBe(403);
    await db.query(`update riders set user_id = $1 where id = $2`, [r.userId, r.id]);
    expect((await receive(r, body)).status).toBe(200);
  });

  it('the password cannot be guessed: five wrong ones lock the confirmation, for that admin only', async () => {
    const r = await makeRider();
    await delivered(r, 500, 0);
    const sent = (await declare(r, 500)).data.id;
    const guesser = await makeAdmin('Cash Guesser', cityId, null);
    const body = { hand_in_id: sent, amount: 500, expected_owed: 500 };
    const reject = (password: string) => api('POST', `/admin/riders/${r.id}/cash-hand-ins/${sent}/reject`, guesser.token, { password, reason: 'guessing' });
    // ten at the same moment, on both routes: five are looked at, the fifth locks
    const guesses = await Promise.all(Array.from({ length: 10 }, (_, n) => (n % 2 ? reject(`wrong-${n}`) : receive(r, { ...body, password: `wrong-${n}` }, guesser))));
    expect(guesses.map((g) => g.status).sort()).toEqual([400, 400, 400, 400, 429, 429, 429, 429, 429, 429]);
    // the right one is not looked at now, here or at the collection points
    const locked = await receive(r, body, guesser);
    expect(locked).toMatchObject({ status: 429, body: { message: expect.stringMatching(/^Too many wrong passwords\. Try again in \d+ minute/) } });
    expect((await reject(PASS)).status).toBe(429);
    const nowhere = '00000000-0000-4000-8000-000000000000';
    expect((await api('POST', `/admin/ocp/settlements/${nowhere}/receive`, guesser.token, { password: PASS })).status).toBe(429);
    expect((await api('POST', `/admin/ocp/shortages/${nowhere}/resolve`, guesser.token, { password: PASS, note: 'x' })).status).toBe(429);
    expect(await owes(r)).toBe(500);
    // the sign-in is not locked by it, and nobody else is held up
    expect((await api('POST', '/admin/login', null, { phone: await one('select phone from users where id = $1', [guesser.id]), password: PASS })).status).toBe(200);
    expect((await receive(r, body)).status).toBe(200);
  });

  it('a busy cashier: right passwords are never counted, and one slip is forgotten after the next right one', async () => {
    const cashier = await makeAdmin('Cash Busy', cityId, null);
    const riders = await Promise.all(Array.from({ length: 12 }, () => makeRider()));
    for (const r of riders) await delivered(r, 300, 0);
    const all = await Promise.all(riders.map((r) => receive(r, { amount: 300, expected_owed: 300 }, cashier)));
    expect(all.map((a) => a.status)).toEqual(Array(12).fill(200));
    const r = await makeRider();
    for (let n = 0; n < 3; n++) {
      await delivered(r, 100, 0);
      for (let slip = 0; slip < 4; slip++) expect((await receive(r, { amount: 100, expected_owed: 100, password: 'slip' }, cashier)).status).toBe(400);
      expect((await receive(r, { amount: 100, expected_owed: 100 }, cashier)).status).toBe(200);
    }
  });

  it('a rider with company cash or a waiting hand-in cannot be deleted', async () => {
    const r = await makeRider();
    await delivered(r, 90, 0);
    const del = () => api('DELETE', `/admin/riders/${r.id}`, clerk.token);
    expect(await del()).toMatchObject({ status: 409, body: { message: expect.stringContaining('still holds Rs 90') } });
    const sent = (await declare(r, 90)).data.id;
    expect(await del()).toMatchObject({ status: 409, body: { message: expect.stringContaining('hand-in of Rs 90 waiting') } });
    await receive(r, { hand_in_id: sent, amount: 40, note: 'part' });
    expect(await del()).toMatchObject({ status: 409, body: { message: expect.stringContaining('still holds Rs 50') } });
    await receive(r, { amount: 50 });
    expect((await del()).status).toBe(200);
    expect(await one(`select deleted_at is not null from riders where id = $1`, [r.id])).toBe(true);
  });

  it('a settlement made before partial amounts still means "settled", whatever its line says', async () => {
    const r = await makeRider();
    const o = await delivered(r, 500, 50);
    const s = await one(`insert into rider_cash_settlements (rider_id, city_id, amount, received_by) values ($1, $2, 300, $3) returning id`, [r.id, cityId, clerk.id]);
    await db.query(`insert into rider_cash_settlement_orders (settlement_id, order_id, amount) values ($1, $2, 300)`, [s, o]);
    expect(await pay(r)).toMatchObject({ paymentPending: 0, cashInHand: 0, pendingOrders: 0, totalSettled: 300 });
    // and the database itself refuses to close a delivery twice
    await expect(db.query(`insert into rider_cash_settlement_orders (settlement_id, order_id, amount) values ((select id from rider_cash_settlements where id <> $1 limit 1), $2, 1)`, [s, o]))
      .rejects.toMatchObject({ code: '23505' });
  });

  it('the owner\'s checks and the corruption audit show the same amounts', async () => {
    await api('POST', '/admin/reconciliation/run', owner, {}, H); // the window starts here
    const cashierBefore = (await api('GET', '/admin/corruption-audit/cash', owner)).data.admins.find((a: any) => a.id === boss.id);
    const r = await makeRider();
    await delivered(r, 30000, 0, 24 * 9);
    await atta(r, 5000, 24 * 8);
    await delivered(r, 7000, 0, 1); // today's: owed, not overdue
    for (const [declared, got] of [[4000, 3000], [3000, 2000], [2500, 2000]]) {
      const id = (await declare(r, declared)).data.id;
      expect((await receive(r, { hand_in_id: id, amount: got, note: 'less than he said' }, boss)).status).toBe(200);
    }
    const no = (await declare(r, 1000)).data.id;
    await api('POST', `/admin/riders/${r.id}/cash-hand-ins/${no}/reject`, boss.token, { password: PASS, reason: 'no cash given' });
    expect((await booksHold(r)).paymentPending).toBe(42000 - 7000);

    // a settlement whose lines do not add up (changed by hand in the database) is found
    const broken = await one(`insert into rider_cash_settlements (rider_id, city_id, amount) values ($1, $2, 11) returning id`, [r.id, cityId]);
    const run = await api('POST', '/admin/reconciliation/run', owner, {}, H);
    await db.query(`delete from rider_cash_settlements where id = $1`, [broken]);
    expect(run.status).toBe(200);
    const summary = (await rows(`select summary from reconciliation_runs order by run_at desc limit 1`))[0].summary;
    expect(summary.rider_cash.mismatches.filter((m: any) => m.rider === r.name)).toEqual([{ type: 'rider_settlement_mismatch', settlement_id: broken, rider: r.name, received: 11, lines: 0 }]);
    expect(summary.rider_cash.differences.filter((d: any) => d.rider_id === r.id).map((d: any) => [d.declared, d.received, d.difference, d.status]))
      .toEqual([[4000, 3000, -1000, 'received'], [3000, 2000, -1000, 'received'], [2500, 2000, -500, 'received'], [1000, 0, -1000, 'rejected']]);
    // the cash in this admin's hands is what was RECEIVED
    expect(summary.cash_by_admin.find((a: any) => a.admin_id === boss.id).rider_cash).toBe(7000);
    const cashierAfter = (await api('GET', '/admin/corruption-audit/cash', owner)).data.admins.find((a: any) => a.id === boss.id);
    expect(cashierAfter.rider_cash - cashierBefore.rider_cash).toBe(7000);

    const { buildEvidence } = await import('../../src/services/corruptionAudit/evidence');
    const today = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    const from = new Date(Date.now() - 20 * 86400e3).toISOString().slice(0, 10);
    const { pack } = await buildEvidence({ from, to: today, cityId });
    expect(pack.dataGaps.filter((g: string) => g.includes('Could not read'))).toEqual([]);
    const of = (code: string, subject: string) => pack.signals.find((s) => s.code === code && s.subject === subject);
    // 30,000 + 5,000 overdue − 7,000 received (oldest first); today's 7,000 is not overdue
    expect(of('rider_cash_overdue', `rider:${r.id}`)).toMatchObject({ amount: 28000, n: 2, strength: 'strong', facts: { cash_overdue: 28000, orders: 2, oldest_order_days_ago: 9 } });
    expect(of('rider_cash_differences', `rider:${r.id}`)).toMatchObject({ amount: 3500, n: 4, facts: { hand_ins: 4, with_a_difference: 4, received_less_than_declared: 4, rejected_no_cash_given: 1 } });
    expect(of('receives_less_than_riders_declare', `admin:${boss.id}`)).toBeTruthy();
  });
});
