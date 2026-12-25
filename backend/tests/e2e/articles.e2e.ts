// ============================================================================
// Info, blog posts, offers and the app widget (migration 83) against a real
// Postgres, driven over HTTP like the admin panel, the website and the app do.
// Pictures go to a stand-in for Supabase Storage inside this process, so the
// upload, the address check and the clean-up are the real code.
// ============================================================================
import http from 'http';
import path from 'path';
import sharp from 'sharp';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const PORT = process.env.E2E_ARTICLES_PORT || '3994';
const STORE_PORT = process.env.E2E_STORE_PORT || '3993';
const BASE = `http://localhost:${PORT}/api`;
const OTP = '123789';
const suite = DATABASE_URL ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
type Res = { status: number; message: string; data: any; meta: any };
async function api(method: string, url: string, token?: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  const form = body instanceof FormData;
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => ({}));
  return { status: res.status, message: json.message, data: json.data, meta: json.meta };
}
const phone = () => `0349${String(Math.floor(1000000 + Math.random() * 8999999))}`;

suite('info, blog, offers and the widget', () => {
  let db: any;
  let store: http.Server;
  const files = new Set<string>();
  let owner = '';
  let cityA = '';
  let cityB = '';
  let adminA = '';
  let adminB = '';
  let viewer = '';
  const tag = `t${Date.now().toString(36)}`;
  const one = async (sql: string, p: unknown[] = []) => Object.values((await db.query(sql, p)).rows[0] ?? {})[0] as any;

  async function login(p: string, password: string): Promise<string> {
    let s = await api('POST', '/admin/login', null, { phone: p, password });
    if (s.data?.requires_otp) s = await api('POST', '/admin/login', null, { phone: p, password, otp: OTP });
    return s.data.tokens.accessToken;
  }
  async function staff(city: string, permissions: string[]): Promise<string> {
    const role = (await api('POST', '/admin/roles', owner, { name: `Content ${tag} ${Math.random()}`.slice(0, 60), city_id: city, permissions })).data.id;
    const p = phone();
    expect((await api('POST', '/admin/roles/users', owner, { phone: p, password: 'Staff12345', full_name: 'Test Staff', role_id: role })).status).toBeLessThan(300);
    return login(p, 'Staff12345');
  }

  beforeAll(async () => {
    store = http.createServer((req, res) => {
      const m = /^\/storage\/v1\/object\/uploads\/(.+)$/.exec(decodeURIComponent(req.url || ''));
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'POST' && m) { files.add(m[1]); res.end(JSON.stringify({ Key: `uploads/${m[1]}`, Id: '1' })); return; }
        if (req.method === 'DELETE') { for (const f of JSON.parse(Buffer.concat(chunks).toString() || '{}').prefixes ?? []) files.delete(f); res.end('[]'); return; }
        res.end('{}');
      });
    });
    await new Promise<void>((r) => store.listen(Number(STORE_PORT), () => r()));
    Object.assign(process.env, {
      DATABASE_URL, DB_SSL: 'false', PORT, NODE_ENV: 'development',
      JWT_SECRET: process.env.JWT_SECRET || 'e'.repeat(64),
      JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || 'f'.repeat(64),
      ADMIN_PHONE: '03001112222', ADMIN_PASSWORD: 'Admin12345',
      OTP_BYPASS_ENABLED: 'true', OTP_BYPASS_CODE: OTP,
      SUPABASE_URL: `http://localhost:${STORE_PORT}`, SUPABASE_SERVICE_ROLE_KEY: 'test-only',
    });
    await import('../../src/app');
    for (let i = 0; i < 240; i++) {
      try { if ((await fetch(`http://localhost:${PORT}/ready`)).status === 200) break; } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    const { Client } = require(path.join(__dirname, '..', '..', 'node_modules', 'pg'));
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    await db.query('DELETE FROM rate_limit_hits').catch(() => undefined);
    await db.query('DELETE FROM auth_lockouts').catch(() => undefined);
    cityA = await one(`insert into service_cities (name, province, is_active) values ($1, 'Punjab', true) returning id`, [`A ${tag}`]);
    cityB = await one(`insert into service_cities (name, province, is_active) values ($1, 'Punjab', true) returning id`, [`B ${tag}`]);
    owner = await login('03001112222', 'Admin12345');
    adminA = await staff(cityA, ['content.view', 'content.manage']);
    adminB = await staff(cityB, ['content.view', 'content.manage']);
    viewer = await staff(cityA, ['orders.view']);
  });

  afterAll(async () => {
    await db?.query('DELETE FROM articles WHERE city_id = ANY($1::uuid[]) OR slug LIKE $2', [[cityA, cityB], `%${tag}%`]).catch(() => undefined);
    await db?.query(`DELETE FROM site_settings WHERE key LIKE 'app_widget_%'`).catch(() => undefined);
    await db?.query('UPDATE service_cities SET is_active = false WHERE id = ANY($1::uuid[])', [[cityA, cityB]]).catch(() => undefined);
    await db?.end().catch(() => undefined);
    store?.close();
  });

  const picture = async (color: string) => {
    const buf = await sharp({ create: { width: 40, height: 30, channels: 3, background: color } }).jpeg().toBuffer();
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(buf)], { type: 'image/jpeg' }), 'x.jpg');
    return api('POST', '/admin/articles/images', adminA, form);
  };
  const publicSlugs = async (q: string) => ((await api('GET', `/articles?limit=100&${q}`)).data as any[]).map((a) => a.slug);

  it('the migration gives the new right to roles that edit the shop front, and only to them', async () => {
    const missing = await one(`
      SELECT count(*)::int FROM admin_role_permissions rp JOIN permissions p ON p.id = rp.permission_id AND p.code = 'settings.update'
       WHERE rp.role_id IN (SELECT id FROM admin_roles WHERE created_at < (SELECT applied_at FROM schema_migrations WHERE filename LIKE '83-%'))
         AND NOT EXISTS (SELECT 1 FROM admin_role_permissions x JOIN permissions q ON q.id = x.permission_id AND q.code = 'content.manage' WHERE x.role_id = rp.role_id)`);
    expect(missing).toBe(0);
    expect((await api('GET', '/admin/articles', viewer)).status).toBe(403);
    expect((await api('POST', '/admin/articles', viewer, { title: 'x' })).status).toBe(403);
    expect((await api('GET', '/admin/articles')).status).toBe(401);
  });

  it('draft → published → taken down: customers see it only while it is published', async () => {
    const made = await api('POST', '/admin/articles', adminA, { kind: 'blog', language: 'ur', title: 'پالک کیسے رکھیں', slug: `palak ${tag}`, body: '## پہلا قدم\n- دھوئیں' });
    expect(made.status).toBe(201);
    expect(made.data).toMatchObject({ status: 'draft', slug: `palak-${tag}`, city_id: cityA, published_at: null });
    const id = made.data.id;
    expect((await api('GET', `/articles/palak-${tag}`)).status).toBe(404);
    expect(await publicSlugs(`city_id=${cityA}`)).not.toContain(`palak-${tag}`);

    const pub = await api('PUT', `/admin/articles/${id}`, adminA, { status: 'published' });
    expect(pub.data.status).toBe('published');
    const page = await api('GET', `/articles/palak-${tag}`);
    expect(page.data).toMatchObject({ title: 'پالک کیسے رکھیں', body: '## پہلا قدم\n- دھوئیں', excerpt: 'پہلا قدم دھوئیں', city_name: `A ${tag}` });
    expect(JSON.stringify(page.data)).not.toMatch(/created_by|updated_by|city_id/); // nothing about the staff
    expect(await publicSlugs(`city_id=${cityA}`)).toContain(`palak-${tag}`);
    expect(await publicSlugs(`city_id=${cityA}&kind=offer`)).not.toContain(`palak-${tag}`);
    expect(await publicSlugs(`city_id=${cityB}`)).not.toContain(`palak-${tag}`);
    expect(await publicSlugs('')).not.toContain(`palak-${tag}`);
    expect(await publicSlugs('all_cities=1')).toContain(`palak-${tag}`);

    // the address is fixed once it has been public, and the first date is kept
    const again = await api('PUT', `/admin/articles/${id}`, adminA, { slug: 'something-else', status: 'draft' });
    expect(again.data.slug).toBe(`palak-${tag}`);
    expect((await api('GET', `/articles/palak-${tag}`)).status).toBe(404);
    const back = await api('PUT', `/admin/articles/${id}`, adminA, { status: 'published' });
    expect(back.data.published_at).toBe(pub.data.published_at);
    expect((await api('DELETE', `/admin/articles/${id}`, adminA)).status).toBe(200);
    expect((await api('GET', `/articles/palak-${tag}`)).status).toBe(404);
  });

  it('a city admin works only in their own city; all-cities posts are the super admin\'s', async () => {
    const b = await api('POST', '/admin/articles', adminB, { title: 'B post', slug: `b-${tag}`, body: 'x', status: 'published', city_id: cityA });
    expect(b.data.city_id).toBe(cityB); // asking for another city changes nothing
    for (const [m, body] of [['GET', undefined], ['PUT', { title: 'hacked' }], ['DELETE', undefined]] as const) {
      expect((await api(m, `/admin/articles/${b.data.id}`, adminA, body)).status).toBe(404);
    }
    const all = await api('POST', '/admin/articles', owner, { title: 'Everywhere', slug: `all-${tag}`, body: 'x', status: 'published', city_id: '' }, { 'X-City-Id': cityA });
    expect(all.data.city_id).toBeNull();
    expect((await api('PUT', `/admin/articles/${all.data.id}`, adminA, { title: 'hacked' })).status).toBe(403);
    expect((await api('DELETE', `/admin/articles/${all.data.id}`, adminA)).status).toBe(403);
    const listA = (await api('GET', '/admin/articles?limit=100', adminA)).data as any[];
    expect(listA.find((x) => x.slug === `all-${tag}`)?.can_edit).toBe(false);
    expect(listA.some((x) => x.slug === `b-${tag}`)).toBe(false);
    for (const c of [cityA, cityB]) expect(await publicSlugs(`city_id=${c}`)).toContain(`all-${tag}`);
    expect((await api('POST', '/admin/articles', owner, { title: 'x', city_id: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    // a city switched off: its posts leave the website
    await db.query('UPDATE service_cities SET is_active = false WHERE id = $1', [cityB]);
    expect((await api('GET', `/articles/b-${tag}`)).status).toBe(404);
    await db.query('UPDATE service_cities SET is_active = true WHERE id = $1', [cityB]);
    expect((await api('GET', `/articles/b-${tag}`)).status).toBe(200);
  });

  it('says plainly what is wrong with a form, and never answers with a server error', async () => {
    const bad = async (body: unknown) => {
      const r = await api('POST', '/admin/articles', adminA, body);
      expect([400, 201]).toContain(r.status);
      return r.status === 400 ? r.message : 'saved';
    };
    expect(await bad({ title: '   ' })).toMatch(/title/i);
    expect(await bad({ title: 'x'.repeat(161) })).toMatch(/too long/);
    expect(await bad({ title: 'x', body: '', status: 'published' })).toMatch(/Write the text/);
    expect(await bad({ title: 'x', kind: 'news' })).toMatch(/Choose what this is/);
    expect(await bad({ title: 'x', body: '![a](https://evil.example/a.jpg)' })).toMatch(/Add picture/);
    expect(await bad({ title: 'x', cover_url: 'https://evil.example/a.jpg' })).toMatch(/main picture/);
    expect(await bad({ title: 'x', kind: 'offer', offer_ends_on: '2026-02-31' })).toMatch(/valid date/);
    expect(await bad({ title: { a: 1 }, body: ['x'], slug: 5 })).toBe('saved');
    expect(await bad({ title: `nul\u0000 ${tag}` })).toBe('saved'); // Postgres refuses \0 in text
    for (const q of ['page=-1', 'limit=abc', 'kind[]=x', 'search=%25%27', `city_id=nonsense`]) {
      expect((await api('GET', `/articles?${q}`)).status).toBe(200);
      expect((await api('GET', `/admin/articles?${q}`, adminA)).status).toBe(200);
    }
    expect((await api('GET', `/articles/${encodeURIComponent("x' OR 1=1")}`)).status).toBe(404);
    expect((await api('GET', '/admin/articles/not-an-id', adminA)).status).toBe(404);
  });

  it('a change is always in the audit log — a U+0000 in the request used to keep it out', async () => {
    const r = await api('POST', '/admin/articles', adminA, { title: `Logged ${tag}`, note: 'a\u0000\u0000b', 'k\u0000': 'keep \\u0000' });
    expect(r.status).toBe(201);
    await new Promise((done) => setTimeout(done, 300)); // the log is written after the answer
    const logged = await one(`SELECT new_data FROM audit_logs WHERE resource = 'articles' AND new_data->>'title' = $1`, [`Logged ${tag}`]);
    expect(logged).toMatchObject({ note: 'ab', k: 'keep \\u0000' });
  });

  it('two posts with one title get two addresses; two people editing do not overwrite each other', async () => {
    const body = { title: `Same ${tag}`, body: 'x' };
    const [a, b] = await Promise.all([api('POST', '/admin/articles', adminA, body), api('POST', '/admin/articles', adminB, body)]);
    expect(a.data.slug).not.toBe(b.data.slug);
    const opened = a.data.updated_at;
    expect((await api('PUT', `/admin/articles/${a.data.id}`, adminA, { title: 'First', expected_updated_at: opened })).status).toBe(200);
    const late = await api('PUT', `/admin/articles/${a.data.id}`, owner, { title: 'Second', expected_updated_at: opened });
    expect(late.status).toBe(409);
    expect((await api('GET', `/admin/articles/${a.data.id}`, adminA)).data.title).toBe('First');
  });

  it('pictures: uploaded, used, and deleted once no post uses them', async () => {
    const [p1, p2] = [await picture('red'), await picture('green')];
    expect(p1.status).toBe(201);
    const key = (u: string) => u.split('/uploads/')[1];
    expect(files.has(key(p1.data.url))).toBe(true);
    const fake = new FormData();
    fake.append('image', new Blob(['<script>'], { type: 'image/jpeg' }), 'x.jpg');
    expect((await api('POST', '/admin/articles/images', adminA, fake)).status).toBe(400);
    const post = await api('POST', '/admin/articles', adminA, { title: `Pic ${tag}`, body: `![سیب](${p1.data.url})`, cover_url: p2.data.url });
    const twin = await api('POST', '/admin/articles', adminA, { title: `Pic2 ${tag}`, body: `![سیب](${p1.data.url})` });
    expect(post.status).toBe(201);
    await api('PUT', `/admin/articles/${post.data.id}`, adminA, { body: 'no picture', cover_url: '' });
    expect(files.has(key(p2.data.url))).toBe(false); // nobody uses it
    expect(files.has(key(p1.data.url))).toBe(true); // the twin still does
    await api('DELETE', `/admin/articles/${twin.data.id}`, adminA);
    expect(files.has(key(p1.data.url))).toBe(false);
  });

  it('the widget: general, a city\'s own, its link, and an offer that ends', async () => {
    const live = async (c: string) => (await api('GET', `/site-settings/app-widget?city_id=${c}`)).data;
    expect((await live(cityA)).link).toBeNull();
    // the general one: super admin with no city chosen
    expect((await api('PUT', '/admin/site-settings/app-widget', owner, { title: 'General', message: 'For all', message_ur: '' })).status).toBe(200);
    expect(await live(cityA)).toMatchObject({ enabled: true, title: 'General', message: 'For all', message_ur: '' });

    const today = await one(`select to_char((now() at time zone 'Asia/Karachi')::date, 'YYYY-MM-DD')`);
    const offer = await api('POST', '/admin/articles', adminA, { kind: 'offer', title: `Offer ${tag}`, body: 'Tafseel', offer_ends_on: today });
    const point = () => api('PUT', '/admin/site-settings/app-widget', adminA, { title: 'City A', message: 'Aaj ki offer', article_id: offer.data.id, button_text: 'Dekhein' });
    expect((await point()).message).toMatch(/Publish it first/); // a draft cannot be advertised
    await api('PUT', `/admin/articles/${offer.data.id}`, adminA, { status: 'published' });
    const saved = await point();
    expect(saved.data).toMatchObject({ has_own: true, city_id: cityA });
    // today is its LAST day: still on
    expect(await live(cityA)).toMatchObject({ title: 'City A', button_text: 'Dekhein', link: { slug: offer.data.slug, kind: 'offer', ends_on: today } });
    expect((await live(cityB)).title).toBe('General'); // the other city is untouched
    // B cannot advertise A's offer
    expect((await api('PUT', '/admin/site-settings/app-widget', adminB, { article_id: offer.data.id })).status).toBe(400);

    // the day after its last day: the widget stops advertising it by itself
    await db.query(`UPDATE articles SET offer_ends_on = offer_ends_on - 1 WHERE id = $1`, [offer.data.id]);
    expect(await live(cityA)).toMatchObject({ title: 'General', link: null });
    expect(await publicSlugs(`city_id=${cityA}`)).not.toContain(offer.data.slug);
    expect((await api('GET', `/articles/${offer.data.slug}`)).data.offer_ended).toBe(true); // an old link still opens
    // the admin is told: what is stored, and what phones show
    const view = (await api('GET', '/admin/site-settings/app-widget', adminA)).data;
    expect(view).toMatchObject({ title: 'City A', article: { live: false }, live: { title: 'General' } });

    // switched off in this city only
    await api('PUT', '/admin/site-settings/app-widget', adminA, { enabled: false });
    expect((await live(cityA)).enabled).toBe(false);
    expect((await live(cityB)).enabled).toBe(true);
    // back to the general one
    expect((await api('DELETE', '/admin/site-settings/app-widget', adminA)).data.has_own).toBe(false);
    expect(await live(cityA)).toMatchObject({ enabled: true, title: 'General' });
    expect((await api('DELETE', '/admin/site-settings/app-widget', owner)).status).toBe(400);
    expect((await api('PUT', '/admin/site-settings/app-widget', viewer, { title: 'x' })).status).toBe(403);
    // old app versions ask without a city and read the same field names
    expect((await api('GET', '/site-settings/app-widget')).data).toMatchObject({ title: 'General', message: 'For all' });
  });
});
