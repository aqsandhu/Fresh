-- Migration 76: Row Level Security on EVERY public table — now and in future
-- (security check S4, 8 Dec 2026).
--
-- Migration 49 switched RLS on (default-deny, no policies) for the tables that
-- existed then. Tables made later never got it: approval_codes,
-- approval_requests, purchase_requests, request_guards, review_reports,
-- wishlist_items. On Supabase every new public table is granted to the
-- `anon` / `authenticated` roles by default, so with the project's anon key
-- these tables could be read and WRITTEN over Supabase's REST API — including
-- planting an approval code for any admin.
--
-- What this file does (each step is safe to run again):
--   1. RLS on for every public table the app owns (49's loop, again).
--   2. Take away the anon / authenticated grants on those tables and their
--      sequences — no shipped client uses Supabase's REST API.
--   3. New tables made by this role get no anon / authenticated grants.
--   4. An event trigger switches RLS on for every NEW public table the moment
--      it is created. Supabase may refuse event triggers to a non-superuser
--      role: then a notice is printed and step 5 still covers it.
--   5. (Not in this file) the migration runner re-checks every public table
--      after each run and switches RLS on where it is off
--      (backend/src/scripts/runSqlMigrations.ts), the API logs an error at
--      boot if any table is open, and the real-database CI suite fails.
--
-- The backend connects as the table owner, which RLS does not restrict, so the
-- app is unaffected. Supabase's service_role (uploads) also bypasses RLS.

-- 1. RLS on (tables belonging to an extension are skipped, e.g. PostGIS's
--    spatial_ref_sys; a table this role does not own is reported, not fatal).
DO $$
DECLARE
  t RECORD;
BEGIN
  FOR t IN
    SELECT c.relname AS tablename
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p')
       AND NOT c.relrowsecurity
       AND NOT EXISTS (
         SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
       )
  LOOP
    BEGIN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
      RAISE NOTICE 'RLS switched on for public.%', t.tablename;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'RLS left as is on public.% (owned by another role)', t.tablename;
    END;
  END LOOP;
END $$;

-- 2. + 3. No REST-API roles on the app's tables (only where those roles exist —
--    plain Postgres in CI / on a laptop has no anon role).
DO $$
DECLARE
  r TEXT;
  t RECORD;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      CONTINUE;
    END IF;
    FOR t IN
      SELECT c.relname, c.relkind
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind IN ('r', 'p', 'S', 'v', 'm')
         AND NOT EXISTS (
           SELECT 1 FROM pg_depend d
            WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
         )
    LOOP
      BEGIN
        IF t.relkind = 'S' THEN
          EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %I', t.relname, r);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t.relname, r);
        END IF;
      EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'Grants left as is on public.% for % (owned by another role)', t.relname, r;
      END;
    END LOOP;
    BEGIN
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'Default privileges for % left as is', r;
    END;
  END LOOP;
END $$;

-- 4. Every NEW public table gets RLS at once. The function never makes the
--    CREATE fail: tables made by an extension's own script are skipped, and any
--    error becomes a warning (the runner's re-check catches what is left).
CREATE OR REPLACE FUNCTION public.fb_enable_rls_on_new_table()
RETURNS event_trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  obj RECORD;
BEGIN
  FOR obj IN
    SELECT * FROM pg_event_trigger_ddl_commands()
     WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
       AND object_type = 'table'
       AND schema_name = 'public'
       AND NOT in_extension
  LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', obj.object_identity);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Could not switch RLS on for %: %', obj.object_identity, SQLERRM;
    END;
  END LOOP;
END;
$fn$;

REVOKE ALL ON FUNCTION public.fb_enable_rls_on_new_table() FROM PUBLIC;

DO $$
BEGIN
  BEGIN
    DROP EVENT TRIGGER IF EXISTS fb_auto_rls_on_new_table;
    CREATE EVENT TRIGGER fb_auto_rls_on_new_table
      ON ddl_command_end
      WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      EXECUTE FUNCTION public.fb_enable_rls_on_new_table();
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'Event trigger not allowed for this role — the migration runner re-check switches RLS on for new tables instead';
  END;
END $$;
