-- ============================================================================
-- 82 — A rider's cash hand-in: both sides write their number.
--
-- The rider says in his app how much he handed in; the admin counts and enters
-- how much was received. If the two differ, both see it at once.
--
-- 1) rider_cash_hand_ins — what the RIDER declared. One waiting per rider;
--    client_ref (made on the phone) makes a repeated send the same hand-in.
-- 2) rider_cash_settlements keeps meaning "cash the office really received"
--    (amount). New: owed_before (the books at that moment) and request_id (the
--    admin's dialog, so a repeated press is the same receipt).
-- 3) The office may receive LESS than what is owed. A delivery can therefore be
--    covered by several settlements: `closes` marks the line that finishes it.
--    What a delivery still owes = due − its lines, and nothing once closed.
--    Every line written before this migration closed its delivery, so the
--    default TRUE keeps old settlements meaning exactly the same.
--    UNIQUE (order_id) becomes "closed once", which still stops the database
--    from ever settling one delivery twice.
-- Safe to run again.
-- ============================================================================

CREATE TABLE IF NOT EXISTS rider_cash_hand_ins (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id        UUID NOT NULL REFERENCES riders(id) ON DELETE RESTRICT,
  city_id         UUID REFERENCES service_cities(id),
  client_ref      VARCHAR(80) NOT NULL,
  declared_amount NUMERIC(12,2) NOT NULL CHECK (declared_amount > 0),
  owed_at_declare NUMERIC(12,2) NOT NULL,
  note            TEXT,
  status          VARCHAR(10) NOT NULL DEFAULT 'waiting'
                  CHECK (status IN ('waiting', 'received', 'rejected', 'cancelled')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT,
  settlement_id   UUID UNIQUE REFERENCES rider_cash_settlements(id) ON DELETE RESTRICT,
  CHECK ((status = 'received') = (settlement_id IS NOT NULL)),
  UNIQUE (rider_id, client_ref)
);
CREATE UNIQUE INDEX IF NOT EXISTS rider_cash_hand_ins_one_waiting
  ON rider_cash_hand_ins (rider_id) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS rider_cash_hand_ins_rider_idx ON rider_cash_hand_ins (rider_id, created_at DESC);

ALTER TABLE rider_cash_settlements ADD COLUMN IF NOT EXISTS owed_before NUMERIC(12,2);
ALTER TABLE rider_cash_settlements ADD COLUMN IF NOT EXISTS request_id VARCHAR(80);
CREATE UNIQUE INDEX IF NOT EXISTS rider_cash_settlements_request_once
  ON rider_cash_settlements (rider_id, request_id) WHERE request_id IS NOT NULL;

ALTER TABLE rider_cash_settlement_orders ADD COLUMN IF NOT EXISTS closes BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE rider_cash_settlement_atta   ADD COLUMN IF NOT EXISTS closes BOOLEAN NOT NULL DEFAULT TRUE;
CREATE UNIQUE INDEX IF NOT EXISTS rider_cash_settlement_orders_closed_once
  ON rider_cash_settlement_orders (order_id) WHERE closes;
CREATE UNIQUE INDEX IF NOT EXISTS rider_cash_settlement_atta_closed_once
  ON rider_cash_settlement_atta (atta_request_id) WHERE closes;

-- The old "one line per delivery" rules (made inline, so found by their column).
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT con.conrelid::regclass AS tbl, con.conname
      FROM pg_constraint con
      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
     WHERE con.contype = 'u'
       AND array_length(con.conkey, 1) = 1
       AND (con.conrelid, a.attname) IN (
         ('rider_cash_settlement_orders'::regclass, 'order_id'),
         ('rider_cash_settlement_atta'::regclass, 'atta_request_id'))
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
  END LOOP;
END $$;

-- Same default-deny posture as every other table (migrations 49 / 76).
ALTER TABLE rider_cash_hand_ins ENABLE ROW LEVEL SECURITY;
