// ============================================================================
// ONE CHECKOUT = ONE ORDER on a weak signal — the real client code
// (packages/shared-types placeOrderOnce, used by the website and the app)
// against the real API and a real Postgres, over a network that loses
// requests and answers. Needs E2E_DATABASE_URL (see jest.e2e.config.js).
// ============================================================================
import { randomUUID } from 'crypto';
import path from 'path';
import {
  checkoutContentTag,
  checkoutLines,
  placeOrderOnce,
  type CheckoutOrder,
  type CheckoutReply,
  type CheckoutStorage,
} from '../../../packages/shared-types/src/placeOrderOnce';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const PORT = process.env.E2E_ORDER_ONCE_PORT || '3995';
const BASE = `http://localhost:${PORT}`;
const OTP = '123789';
const suite = DATABASE_URL ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
const BM = path.join(__dirname, '..', '..', 'node_modules');

type Res = { status: number; body: any; data: any };
async function api(method: string, url: string, token?: string | null, body?: unknown): Promise<Res> {
  const res = await fetch(`${BASE}/api${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const parsed: any = await res.json().catch(() => ({}));
  return { status: res.status, body: parsed, data: parsed?.data };
}
const phone = () => `0349${String(Math.floor(1000000 + Math.random() * 8999999))}`;

suite('one checkout = one order', () => {
  let db: any;
  let cityId = '';
  let categoryId = '';
  let customer = '';
  let customerId = '';
  let address = '';
  let slotId = '';
  const tag = Math.floor(Math.random() * 1e6);
  const tomorrow = new Date(Date.now() + (5 + 24) * 3600 * 1000).toISOString().slice(0, 10);

  const one = async (sql: string, params: unknown[] = []) => {
    const r = await db.query(sql, params);
    return r.rows[0] ? (Object.values(r.rows[0])[0] as any) : null;
  };
  const product = (name: string, stock: number): Promise<string> =>
    one(
      `insert into products (name_en, name_ur, slug, category_id, price, stock_quantity, city_id, is_active, unit_type)
       values ($1, $1, $2, $3, 300, $4, $5, true, 'kg') returning id`,
      [`Once ${name} ${tag}`, `once-${name}-${tag}-${randomUUID()}`, categoryId, stock, cityId]
    );
  const newCustomer = async (name: string) => {
    const p = phone();
    await api('POST', '/auth/send-otp', null, { phone: p });
    const reg = await api('POST', '/auth/verify-register', null, { phone: p, code: OTP, full_name: name });
    const token = reg.data.tokens.accessToken as string;
    const adr = await api('POST', '/addresses', token, { written_address: 'House 9, Street 4', area_name: 'Model Town', city: 'Gujrat', latitude: 32.57, longitude: 74.07 });
    return { token, id: (await one(`select id from users where phone like '%' || $1`, [p.slice(1)])) as string, address: adr.data.id as string };
  };
  const ordersOf = async (productId: string) =>
    Number(await one(`select count(distinct order_id) from order_items where product_id = $1`, [productId]));
  const reserved = async (productId: string) => Number(await one(`select reserved_quantity from products where id = $1`, [productId]));
  const booked = async () => Number((await one(`select sum(booked_count) from time_slot_bookings where time_slot_id = $1`, [slotId])) ?? 0);

  // ── The phone ────────────────────────────────────────────────────────────
  type Fate = 'ok' | 'request-lost' | 'answer-lost';
  const memory = (): CheckoutStorage & { map: Map<string, string> } => {
    const map = new Map<string, string>();
    return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } };
  };
  /** One press of "Place Order". `net` decides the fate of each call, in order; 'ok' once it runs out. */
  const press = (o: {
    storage: CheckoutStorage;
    lines: { product_id: string; quantity: number }[];
    net?: Fate[];
    next?: () => Fate;
    who?: { token: string; address: string };
    another?: (previous: CheckoutOrder) => boolean;
  }) => {
    const who = o.who ?? { token: customer, address };
    const fates = [...(o.net ?? [])];
    const over = async (send: () => Promise<Res>) => {
      const fate = o.next ? o.next() : fates.shift() ?? 'ok';
      if (fate === 'request-lost') throw new Error('Network Error');
      const res = await send();
      if (fate === 'answer-lost') throw new Error('timeout of 30000ms exceeded');
      if (res.status >= 400) throw Object.assign(new Error(res.body?.message), { response: { status: res.status, data: res.body } });
      return res;
    };
    const body = { address_id: who.address, city_id: cityId, time_slot_id: slotId, requested_delivery_date: tomorrow, payment_method: 'cash_on_delivery' };
    return placeOrderOnce({
      storage: o.storage,
      scope: 'customer',
      content: { ...body, lines: checkoutLines(o.lines) },
      prepare: () => over(() => api('POST', '/cart/sync', who.token, { city_id: cityId, items: o.lines.map((l) => ({ ...l, unit: 'full', quality: 'A' })) })),
      send: async (ref) => (await over(() => api('POST', '/orders', who.token, { ...body, ...ref }))).data as CheckoutReply,
      lookup: async (id) => {
        const d = (await over(() => api('GET', `/orders/checkout/${id}`, who.token))).data;
        return d?.order ? (d as CheckoutReply) : null;
      },
      confirmAnother: async (previous) => o.another?.(previous) ?? false,
      wait: async () => undefined,
    });
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL,
      DB_SSL: 'false',
      PORT,
      NODE_ENV: 'development',
      JWT_SECRET: process.env.JWT_SECRET || 'e'.repeat(64),
      JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || 'f'.repeat(64),
      OTP_BYPASS_ENABLED: 'true',
      OTP_BYPASS_CODE: OTP,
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
    cityId = await one(`select id from service_cities where name = 'Gujrat' limit 1`);
    categoryId = await one(`select id from categories order by created_at limit 1`);
    slotId = await one(`insert into time_slots (slot_name, start_time, end_time, status, max_orders) values ($1, '00:00', '23:59', 'available', 100000) returning id`, [`Once ${tag}`]);
    const c = await newCustomer('Weak Signal');
    customer = c.token;
    customerId = c.id;
    address = c.address;
  });

  afterAll(async () => {
    await db?.query(`update products set is_active = false where name_en like $1`, [`Once %${tag}`]);
    await db?.query(`update time_slots set status = 'unavailable' where id = $1`, [slotId]).catch(() => undefined);
    await db?.end().catch(() => undefined);
  });

  it('a good signal: one press places the order, nothing is left behind on the phone', async () => {
    const p = await product('good', 10);
    const phoneStore = memory();
    const r = await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }] });
    expect(r.outcome).toBe('placed');
    expect(await ordersOf(p)).toBe(1);
    expect(phoneStore.map.size).toBe(0);
  });

  it('the answer is lost: the same press finds the order — one order; stock, slot and coupon counted once', async () => {
    const p = await product('answer', 10);
    const code = `ONCE${tag}`;
    await db.query(`insert into coupons (code, discount_type, discount_value, is_active, usage_limit_per_user) values ($1, 'fixed', 20, true, 1)`, [code]);
    const slotBefore = await booked();
    await api('POST', '/cart/sync', customer, { city_id: cityId, items: [{ product_id: p, quantity: 2 }] });
    expect((await api('POST', '/cart/apply-coupon', customer, { code })).status).toBe(200);
    const phoneStore = memory();
    const r = await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 2 }], net: ['ok', 'answer-lost'] });
    expect(r.outcome).toBe('repeat');
    expect(await ordersOf(p)).toBe(1);
    expect(await reserved(p)).toBe(2);
    expect((await booked()) - slotBefore).toBe(1);
    expect(await one(`select used_count from coupons where code = $1`, [code])).toBe(1);
    expect(Number(await one(`select count(*) from coupon_redemptions where order_id = $1`, [r.order.id]))).toBe(1);
    expect(phoneStore.map.size).toBe(0);
  });

  it('the request never arrives: it is sent again by itself — a single press is enough', async () => {
    const p = await product('request', 10);
    const r = await press({ storage: memory(), lines: [{ product_id: p, quantity: 1 }], net: ['ok', 'request-lost'] });
    expect(r.outcome).toBe('placed');
    expect(await ordersOf(p)).toBe(1);
  });

  it('no signal at all after the order was saved, the app is closed, reopened and pressed again — even for the last item in stock', async () => {
    const p = await product('last', 1);
    const phoneStore = memory(); // the phone keeps this when the app closes
    await expect(
      press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }], net: ['ok', 'answer-lost', 'request-lost', 'request-lost'] })
    ).rejects.toMatchObject({ unconfirmed: true, message: expect.stringMatching(/will not get two orders/) });
    expect(await ordersOf(p)).toBe(1);
    const r = await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }] });
    expect(r.outcome).toBe('repeat');
    expect(await ordersOf(p)).toBe(1);
    expect(await reserved(p)).toBe(1);
  });

  it('the same request arriving six times at the same moment makes one order; everyone gets that order', async () => {
    const p = await product('race', 50);
    await api('POST', '/cart/sync', customer, { city_id: cityId, items: [{ product_id: p, quantity: 1 }] });
    const body = { address_id: address, city_id: cityId, time_slot_id: slotId, requested_delivery_date: tomorrow, payment_method: 'cash_on_delivery', checkout_id: randomUUID(), content_tag: checkoutContentTag('x') };
    const all = await Promise.all(Array.from({ length: 6 }, () => api('POST', '/orders', customer, body)));
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    expect(all.filter((r) => r.status === 200)).toHaveLength(5);
    expect(new Set(all.map((r) => r.data.order.id)).size).toBe(1);
    expect(await ordersOf(p)).toBe(1);
  });

  it('the server fails halfway: nothing is kept, and the same id then places the order', async () => {
    const p = await product('halfway', 10);
    await db.query(`create or replace function once_fail() returns trigger language plpgsql as $f$ begin if new.product_id = '${p}' then raise exception 'boom'; end if; return new; end $f$`);
    await db.query(`create trigger once_fail before insert on order_items for each row execute function once_fail()`);
    const phoneStore = memory();
    try {
      await expect(press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }] })).rejects.toBeTruthy();
      expect(await ordersOf(p)).toBe(0);
      expect(await reserved(p)).toBe(0);
    } finally {
      await db.query('drop trigger once_fail on order_items; drop function once_fail()');
    }
    const r = await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }] });
    expect(r.outcome).toBe('placed');
    expect(await ordersOf(p)).toBe(1);
  });

  it('the same basket ordered again on purpose is a second order', async () => {
    const p = await product('again', 10);
    const phoneStore = memory();
    const a = await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }] });
    const b = await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }] });
    expect(b.outcome).toBe('placed');
    expect(b.order.id).not.toBe(a.order.id);
    expect(await ordersOf(p)).toBe(2);
  });

  it('the cart was changed after an unanswered press: the customer is asked, never guessed for', async () => {
    const lost: Fate[] = ['ok', 'answer-lost', 'request-lost', 'request-lost'];
    for (const another of [false, true]) {
      const p = await product(`changed-${another}`, 20);
      const phoneStore = memory();
      await expect(press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }], net: lost })).rejects.toMatchObject({ unconfirmed: true });
      const asked: CheckoutOrder[] = [];
      const r = await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 3 }], another: (o) => { asked.push(o); return another; } });
      expect(asked).toHaveLength(1);
      expect(asked[0].order_number).toBeTruthy();
      expect(r.outcome).toBe(another ? 'placed' : 'previous');
      expect(await ordersOf(p)).toBe(another ? 2 : 1);
    }
  });

  it('the unanswered order was cancelled meanwhile: the next press places a new one without asking', async () => {
    const p = await product('cancelled', 10);
    const phoneStore = memory();
    await expect(
      press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }], net: ['ok', 'answer-lost', 'request-lost', 'request-lost'] })
    ).rejects.toMatchObject({ unconfirmed: true });
    const first = await one(`select order_id from order_items where product_id = $1`, [p]);
    expect((await api('PUT', `/orders/${first}/cancel`, customer, { reason: 'changed my mind' })).status).toBe(200);
    const r = await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }] });
    expect(r.outcome).toBe('placed');
    expect(r.order.id).not.toBe(first);
  });

  it('an older app without an id, and an unusable id, still order', async () => {
    const p = await product('old', 10);
    for (const extra of [{}, { checkout_id: 'not-an-id', content_tag: 'x'.repeat(500) }, { checkout_id: null }]) {
      await api('POST', '/cart/sync', customer, { city_id: cityId, items: [{ product_id: p, quantity: 1 }] });
      const r = await api('POST', '/orders', customer, { address_id: address, city_id: cityId, time_slot_id: slotId, requested_delivery_date: tomorrow, payment_method: 'cash_on_delivery', ...extra });
      expect(r.status).toBe(201);
    }
    expect(await ordersOf(p)).toBe(3);
  });

  it('an id belongs to its customer: another account neither sees that order nor is blocked by it', async () => {
    const p = await product('other', 10);
    const id = randomUUID();
    const other = await newCustomer('Someone Else');
    for (const who of [{ token: customer, address }, other]) {
      await api('POST', '/cart/sync', who.token, { city_id: cityId, items: [{ product_id: p, quantity: 1 }] });
      const r = await api('POST', '/orders', who.token, { address_id: who.address, city_id: cityId, time_slot_id: slotId, requested_delivery_date: tomorrow, payment_method: 'cash_on_delivery', checkout_id: id });
      expect(r.status).toBe(201);
    }
    const mine = await api('GET', `/orders/checkout/${id}`, customer);
    const theirs = await api('GET', `/orders/checkout/${id}`, other.token);
    expect(mine.data.order.id).not.toBe(theirs.data.order.id);
    expect((await api('GET', `/orders/checkout/${randomUUID()}`, customer)).data).toEqual({ order: null });
    expect((await api('GET', `/orders/checkout/${id}`)).status).toBe(401);
  });

  it('60 checkouts on a very bad line (4 of 10 calls lose the request or the answer): never two, never none', async () => {
    const p = await product('storm', 1000);
    let seed = 20261225; // repeatable
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const next = (): Fate => { const x = rnd(); return x < 0.2 ? 'request-lost' : x < 0.4 ? 'answer-lost' : 'ok'; };
    const phoneStore = memory();
    let presses = 0;
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      for (;;) {
        presses++;
        try {
          seen.add((await press({ storage: phoneStore, lines: [{ product_id: p, quantity: 1 }], next })).order.id);
          break;
        } catch { /* the customer presses again */ }
        expect(presses).toBeLessThan(1000);
      }
      expect(await ordersOf(p)).toBe(i + 1);
    }
    expect(seen.size).toBe(60);
    expect(await reserved(p)).toBe(60);
    // eslint-disable-next-line no-console
    console.log(`very bad line: 60 checkouts, ${presses} presses, ${seen.size} orders`);
  });

  it('a restaurant: a repeat long after the old 30-second window is still the same order; a new checkout is a new order at once', async () => {
    const bcrypt = require(path.join(BM, 'bcryptjs'));
    const p = await product('b2b', 100);
    await db.query(`update products set available_for_restaurants = true, restaurant_enabled_a = true, restaurant_price_a = 250 where id = $1`, [p]);
    const rp = phone();
    await db.query(`insert into restaurants (business_name, owner_name, phone, pin_hash, address, city, city_id, status) values ($1, 'O', $2, $3, 'GT Road', 'Gujrat', $4, 'approved')`,
      [`Once ${tag}`, `+92${rp.slice(1)}`, bcrypt.hashSync('4826', 4), cityId]);
    const token = (await api('POST', '/restaurant/login', null, { phone: rp, pin: '4826' })).data.token;
    await db.query(`insert into site_settings (key, value) values ('restaurant_delivery_urgent_charge', '150') on conflict do nothing`);
    const body = { items: [{ product_id: p, quantity: 5, unit: 'full', quality: 'A' }], urgent_delivery: true, checkout_id: randomUUID(), content_tag: 't1' };
    const first = await api('POST', '/restaurant/orders', token, body);
    expect(first.status).toBe(201);
    await db.query(`update orders set created_at = now() - interval '10 minutes' where id = $1`, [first.data.id]);
    const repeat = await api('POST', '/restaurant/orders', token, body);
    expect(repeat.status).toBe(200);
    expect(repeat.data).toMatchObject({ id: first.data.id, already_placed: true, content_tag: 't1' });
    expect((await api('GET', `/restaurant/orders/checkout/${body.checkout_id}`, token)).data.order.id).toBe(first.data.id);
    const second = await api('POST', '/restaurant/orders', token, { ...body, checkout_id: randomUUID() });
    const third = await api('POST', '/restaurant/orders', token, { ...body, checkout_id: randomUUID() });
    expect([second.status, third.status]).toEqual([201, 201]);
    expect(await ordersOf(p)).toBe(3);
  });

  it('the books still balance: every order of this customer has lines, and no checkout row is left without its order', async () => {
    expect(Number(await one(`select count(*) from orders o where o.user_id = $1 and not exists (select 1 from order_items i where i.order_id = o.id)`, [customerId]))).toBe(0);
    expect(Number(await one(`select count(*) from order_checkouts c left join orders o on o.id = c.order_id where o.id is null`))).toBe(0);
  });
});
