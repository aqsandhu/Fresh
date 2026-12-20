// ============================================================================
// Row Level Security on EVERY public table (security check S4, 8 Dec 2026).
//
// Migration 49 locked the tables that existed then; six tables made later were
// left open to Supabase's REST API (anon / authenticated roles). Three layers
// now keep every table — present and future — locked:
//   1. migration 76 locks them all and adds an event trigger that locks each
//      NEW public table the moment it is created (where the database allows
//      event triggers);
//   2. the migration runner calls lockOpenTables() after every run;
//   3. the API logs an error at boot if any table is still open, and the
//      real-database CI suite fails (tests/e2e/rowLevelSecurity.e2e.ts).
// The backend connects as the table owner, which RLS does not restrict.
// ============================================================================

type Query = (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;

/** Public tables the app owns (not an extension's, e.g. PostGIS) with RLS switched off. */
export const OPEN_TABLES_SQL = `
  SELECT c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relkind IN ('r', 'p')
     AND NOT c.relrowsecurity
     AND NOT EXISTS (
       SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
     )
   ORDER BY c.relname`;

export async function findOpenTables(query: Query): Promise<string[]> {
  const result = await query(OPEN_TABLES_SQL);
  return result.rows.map((r) => String(r.table_name));
}

const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/**
 * Switch RLS on for every open public table. Returns what was locked and what
 * could not be (e.g. a table owned by another role) — never throws for one table.
 */
export async function lockOpenTables(query: Query): Promise<{ locked: string[]; failed: Array<{ table: string; error: string }> }> {
  const locked: string[] = [];
  const failed: Array<{ table: string; error: string }> = [];
  for (const table of await findOpenTables(query)) {
    try {
      await query(`ALTER TABLE public.${quoteIdent(table)} ENABLE ROW LEVEL SECURITY`);
      locked.push(table);
    } catch (err) {
      failed.push({ table, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { locked, failed };
}
