// ============================================================================
// ROW LEVEL SECURITY ON EVERY TABLE — security check S4 (8 Dec 2026)
// ----------------------------------------------------------------------------
// Migration 49 locked the tables that existed then; six tables made later
// were open to Supabase's REST API (anon key). Migration 76 locks them all and
// adds an event trigger so every table created LATER is locked the moment it
// is made. This runs on the real database (schema.sql + every migration), so
// a new migration that adds an open table fails CI here.
// ============================================================================
import path from 'path';
import { findOpenTables } from '../../src/utils/rowLevelSecurity';

const DATABASE_URL = process.env.E2E_DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
const BM = path.join(__dirname, '..', '..', 'node_modules');

suite('row level security on every public table', () => {
  let db: any;
  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);
  const rls = async (table: string) =>
    (await q(`SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass($1)`, [`public.${table}`])).rows[0]?.relrowsecurity;

  beforeAll(async () => {
    const { Client } = require(path.join(BM, 'pg'));
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
  });

  afterAll(async () => {
    await db?.end().catch(() => undefined);
  });

  it('no public table has RLS switched off (after schema + all migrations)', async () => {
    expect(await findOpenTables(q)).toEqual([]);
  });

  it('the six tables found open on 8 Dec are locked', async () => {
    for (const t of ['approval_codes', 'approval_requests', 'purchase_requests', 'request_guards', 'review_reports', 'wishlist_items']) {
      const on = await rls(t);
      if (on !== undefined) expect({ table: t, rls: on }).toEqual({ table: t, rls: true });
    }
  });

  it('the auto-lock event trigger is installed', async () => {
    const r = await q(`SELECT evtenabled FROM pg_event_trigger WHERE evtname = 'fb_auto_rls_on_new_table'`);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].evtenabled).not.toBe('D');
  });

  it('a table created LATER is locked the moment it is made (CREATE TABLE and CREATE TABLE AS)', async () => {
    const plain = `fb_rls_probe_${Date.now()}`;
    const copy = `${plain}_as`;
    try {
      await q(`CREATE TABLE public.${plain} (id int)`);
      await q(`CREATE TABLE public.${copy} AS SELECT 1 AS id`);
      expect(await rls(plain)).toBe(true);
      expect(await rls(copy)).toBe(true);
    } finally {
      await q(`DROP TABLE IF EXISTS public.${plain}, public.${copy}`);
    }
  });

  it('the REST-API roles (where they exist) hold no grant on any public table', async () => {
    const r = await q(`
      SELECT c.relname, ro.rolname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_roles ro ON ro.rolname IN ('anon', 'authenticated')
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
         AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
         AND (has_table_privilege(ro.oid, c.oid, 'SELECT') OR has_table_privilege(ro.oid, c.oid, 'INSERT')
              OR has_table_privilege(ro.oid, c.oid, 'UPDATE') OR has_table_privilege(ro.oid, c.oid, 'DELETE'))`);
    expect(r.rows).toEqual([]);
  });
});
