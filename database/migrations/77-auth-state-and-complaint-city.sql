-- Migration 77 (security check, 8 Dec 2026)
--
-- S5: sign-in counters survive restarts. Without REDIS_URL the per-account
-- lockout (5 wrong PINs / passwords) and the sign-in rate limits lived in the
-- server's memory and every restart / deploy wiped them. They now live here.
-- Keys are SHA-256 hashes — no phone number or IP is stored. Only the backend
-- (table owner) touches these tables; RLS is on like every other table.
--
-- S6: a complaint with no city was shown to EVERY city's admin (customer name,
-- phone, message). New complaints now always get a city when one can be told;
-- this fills the city of the old ones the same way (latest order of that
-- customer, else their newest saved address). What is still empty is seen
-- only by the super admin.

CREATE TABLE IF NOT EXISTS auth_lockouts (
  key        TEXT PRIMARY KEY,
  entry      JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_lockouts_expires ON auth_lockouts (expires_at);
ALTER TABLE auth_lockouts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS rate_limit_hits (
  key      TEXT PRIMARY KEY,
  hits     INTEGER NOT NULL DEFAULT 0,
  reset_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_reset ON rate_limit_hits (reset_at);
ALTER TABLE rate_limit_hits ENABLE ROW LEVEL SECURITY;

-- S6 backfill (only rows that have no city).
UPDATE complaints c
   SET city_id = src.city_id
  FROM (
    SELECT c2.id,
           COALESCE(
             (SELECT COALESCE(o.city_id,
                              (SELECT sc.id FROM service_cities sc
                                WHERE LOWER(sc.name) = LOWER(o.delivery_address_snapshot->>'city') LIMIT 1))
                FROM orders o
               WHERE o.id = c2.order_id),
             (SELECT COALESCE(o.city_id,
                              (SELECT sc.id FROM service_cities sc
                                WHERE LOWER(sc.name) = LOWER(o.delivery_address_snapshot->>'city') LIMIT 1))
                FROM orders o
               WHERE o.user_id = c2.user_id AND o.deleted_at IS NULL
               ORDER BY o.created_at DESC LIMIT 1),
             (SELECT sc.id FROM addresses a
                JOIN service_cities sc ON LOWER(sc.name) = LOWER(a.city)
               WHERE a.user_id = c2.user_id AND a.deleted_at IS NULL
               ORDER BY a.is_default DESC NULLS LAST, a.created_at DESC LIMIT 1)
           ) AS city_id
      FROM complaints c2
     WHERE c2.city_id IS NULL
  ) src
 WHERE c.id = src.id
   AND src.city_id IS NOT NULL;
