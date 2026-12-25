// ============================================================================
// PIN AUTH DB SETUP — idempotent column migration + safe column detection
// ============================================================================
// Supabase *pooler* (port 6543) often rejects DDL. We probe information_schema
// first and never SELECT pin_hash until the column exists.

import { asCaughtError } from '../utils/caughtError';
import { Pool } from 'pg';
import { query } from './database';
import logger from '../utils/logger';
import { buildSslConfig } from './dbSsl';

import { schemaSelfHealEnabled } from './schemaSelfHeal';
import { ApiError } from '../middleware/errorHandler';

/** The PIN could not be checked at all — never to be confused with a wrong PIN. */
export const PIN_CHECK_UNAVAILABLE_MESSAGE = 'We could not check your PIN right now. Your PIN is fine — please try again in a moment.';

let pinColumnsCached: boolean | null = null;
let ensurePinColumnsPromise: Promise<boolean> | null = null;

function isMissingColumnError(error: unknown): boolean {
  const err = error as { code?: string; message?: string };
  if (err?.code) return err.code === '42703'; // undefined_column
  return /column .*pin_hash.* does not exist/i.test(String(err?.message || ''));
}

/** Test helper: forget what was learned about the columns. */
export function resetPinColumnsCache(): void {
  pinColumnsCached = null;
}

/**
 * Check whether users.pin_hash exists (cached after the first ANSWER).
 *
 * A failed probe (the database waking up, one lost connection) is not an
 * answer: it is thrown and never remembered. It used to be remembered as
 * "there is no PIN column" until the server was restarted, and from then on
 * every correct PIN was refused as "Invalid phone or PIN" and every customer
 * was sent to the one-time code because pin-status said they had no PIN.
 */
export async function hasPinColumns(): Promise<boolean> {
  if (pinColumnsCached !== null) return pinColumnsCached;

  try {
    const result = await query(
      `SELECT 1
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'users'
          AND column_name = 'pin_hash'
        LIMIT 1`
    );
    pinColumnsCached = (result.rowCount ?? 0) > 0;
    return pinColumnsCached;
  } catch (errorCaught: unknown) {
    const error = asCaughtError(errorCaught);
    logger.warn('Could not probe pin_hash column — will ask again', { error: error?.message });
    throw new ApiError(PIN_CHECK_UNAVAILABLE_MESSAGE, 503);
  }
}

/** Derive a direct DB URL for DDL when Render uses Supabase pooler on :6543. */
export function getMigrationConnectionString(): string | null {
  const direct = process.env.DATABASE_MIGRATION_URL || process.env.DIRECT_DATABASE_URL;
  if (direct) return direct;

  const url = process.env.DATABASE_URL;
  if (!url) return null;

  // Supabase pooler → direct host (best-effort; override with DATABASE_MIGRATION_URL if needed)
  if (url.includes('pooler.supabase.com') && url.includes(':6543')) {
    try {
      const parsed = new URL(url);
      const user = parsed.username; // postgres.PROJECT_REF
      const projectRef = user.includes('.') ? user.split('.')[1] : user.replace('postgres', '');
      const password = parsed.password;
      if (projectRef && password) {
        return `postgresql://postgres:${encodeURIComponent(password)}@db.${projectRef}.supabase.co:5432/postgres?sslmode=require`;
      }
    } catch {
      /* fall through */
    }
  }

  return url;
}

async function runAlterOnConnection(connectionString: string): Promise<boolean> {
  const pool = new Pool({
    connectionString,
    ssl: buildSslConfig(connectionString),
    max: 1,
    connectionTimeoutMillis: 15000,
  });

  try {
    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS pin_hash VARCHAR(255)
    `);
    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS pin_set_at TIMESTAMPTZ
    `);
    return true;
  } finally {
    await pool.end().catch(() => undefined);
  }
}

/** Try to add pin columns. Returns true when columns are present afterward. */
export async function ensurePinColumns(): Promise<boolean> {
  if (!schemaSelfHealEnabled()) return hasPinColumns(); // migrations own the schema (config/schemaSelfHeal.ts)
  if (await hasPinColumns()) return true;
  if (ensurePinColumnsPromise) return ensurePinColumnsPromise;

  ensurePinColumnsPromise = (async () => {
    const migrationUrl = getMigrationConnectionString();
    if (!migrationUrl) {
      logger.warn('PIN columns missing and no DATABASE_URL for migration');
      return false;
    }

    try {
      await runAlterOnConnection(migrationUrl);
      pinColumnsCached = null;
      const ready = await hasPinColumns();
      if (ready) {
        logger.info('PIN auth columns added on users table');
      } else {
        logger.warn(
          'PIN columns still missing after migration attempt — run database/migrations/01-add-pin-to-users.sql in Supabase SQL Editor'
        );
      }
      return ready;
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      logger.warn('Could not add PIN columns automatically', { error: error?.message });
      pinColumnsCached = null; // ask again next time
      return false;
    }
  })();

  try {
    return await ensurePinColumnsPromise;
  } finally {
    ensurePinColumnsPromise = null;
  }
}

/** Lookup user for pin-status without touching pin_hash when column is absent. */
export async function getPinStatusForPhone(
  normalizedPhone: string
): Promise<{ exists: boolean; hasPin: boolean; fullName?: string }> {
  await ensurePinColumns();
  const pinReady = await hasPinColumns();

  if (pinReady) {
    try {
      const result = await query<{ has_pin: boolean; full_name: string }>(
        `SELECT pin_hash IS NOT NULL AS has_pin, full_name
           FROM users
          WHERE phone = $1 AND deleted_at IS NULL`,
        [normalizedPhone]
      );
      if (result.rows.length === 0) {
        return { exists: false, hasPin: false };
      }
      return {
        exists: true,
        hasPin: !!result.rows[0].has_pin,
        fullName: result.rows[0].full_name,
      };
    } catch (error) {
      if (!isMissingColumnError(error)) throw error;
      pinColumnsCached = false;
    }
  }

  const fallback = await query<{ full_name: string }>(
    `SELECT full_name FROM users WHERE phone = $1 AND deleted_at IS NULL`,
    [normalizedPhone]
  );
  if (fallback.rows.length === 0) {
    return { exists: false, hasPin: false };
  }
  return { exists: true, hasPin: false, fullName: fallback.rows[0].full_name };
}

export { isMissingColumnError };
