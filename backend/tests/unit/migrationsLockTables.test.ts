// Supabase opens every new public table to its REST API unless row level
// security is on. The automatic trigger (migration 76) may be refused there, so
// each migration that makes a table switches it on itself.
import fs from 'fs';
import path from 'path';

const DIR = path.join(__dirname, '..', '..', '..', 'database', 'migrations');
/** Up to 78 are applied on the live database; migration 76 and the runner's check cover them. */
const FIRST = 79;

it('a migration that creates a table enables row level security in the same file', () => {
  const open: string[] = [];
  let made = 0;
  for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith('.sql') && parseInt(f, 10) >= FIRST)) {
    const sql = fs.readFileSync(path.join(DIR, file), 'utf8').replace(/--.*$/gm, '');
    for (const [, table] of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?(\w+)/gi)) {
      made += 1;
      if (!new RegExp(`ALTER TABLE (?:public\\.)?${table}\\s+ENABLE ROW LEVEL SECURITY`, 'i').test(sql)) open.push(`${file}: ${table}`);
    }
  }
  expect(made).toBeGreaterThanOrEqual(4);
  expect(open).toEqual([]);
});
