-- ============================================================================
-- 81: every order status change is written down, and goods that are still with
--     a rider after a cancel stay on the books until they come back.
--
-- 1) order_status_history: who changed which order from what to what, when,
--    why, who approved it and who holds the cash. A TRIGGER writes it, so no
--    path (office, bulk, rider app, collection point, customer, webhook, a
--    query typed by hand) can change a status without leaving a row. The
--    server passes who / why in the transaction-local setting
--    app.status_ctx; without it the row still exists, only with no name.
--    Rows are never changed afterwards.
-- 2) orders.goods_due_*: an order cancelled while the rider was on the road.
--    Its stock stays reserved until the office says "goods are back" (stock
--    is released) or "goods never came back" (written off, second person).
-- 3) riders.location_heartbeat_since: the phone promised a position every two
--    minutes from here on. Silence then means "cannot be followed" and the
--    server ends the duty (utils/riderSilence.ts). NULL = older app, left alone.
-- Safe to run again.
-- ============================================================================

CREATE TABLE IF NOT EXISTS order_status_history (
  id             BIGSERIAL PRIMARY KEY,
  order_id       UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status    VARCHAR(30),
  to_status      VARCHAR(30) NOT NULL,
  actor_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_role     VARCHAR(20),
  reason_code    VARCHAR(40),
  reason         TEXT,
  approved_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  cash_with      VARCHAR(10),
  goods_returned BOOLEAN,
  rider_id       UUID REFERENCES riders(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS order_status_history_order_idx ON order_status_history (order_id, id);
CREATE INDEX IF NOT EXISTS order_status_history_actor_idx ON order_status_history (actor_id, created_at DESC);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS goods_due_rider_id UUID REFERENCES riders(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS goods_due_since    TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS goods_due_outcome  VARCHAR(10);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS goods_due_closed_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS goods_due_closed_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS goods_due_note     TEXT;
CREATE INDEX IF NOT EXISTS orders_goods_due_open_idx
  ON orders (goods_due_since) WHERE goods_due_since IS NOT NULL AND goods_due_outcome IS NULL;

CREATE OR REPLACE FUNCTION record_order_status_change()
RETURNS TRIGGER AS $$
DECLARE
  raw TEXT := NULLIF(current_setting('app.status_ctx', TRUE), '');
  ctx JSONB := '{}'::jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF raw IS NOT NULL THEN
    ctx := raw::jsonb;
  END IF;
  INSERT INTO order_status_history
    (order_id, from_status, to_status, actor_id, actor_role, reason_code, reason, approved_by, cash_with, goods_returned, rider_id)
  VALUES (
    NEW.id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.status::text END,
    NEW.status::text,
    NULLIF(ctx->>'actor_id', '')::uuid,
    NULLIF(ctx->>'actor_role', ''),
    NULLIF(ctx->>'reason_code', ''),
    NULLIF(ctx->>'reason', ''),
    NULLIF(ctx->>'approved_by', '')::uuid,
    CASE WHEN NEW.status = 'delivered' AND NEW.payment_method = 'cash_on_delivery' THEN
      CASE WHEN NEW.ocp_id IS NOT NULL THEN 'ocp'
           WHEN NEW.cash_received_by IS NOT NULL THEN 'office'
           WHEN NEW.rider_id IS NOT NULL THEN 'rider' END
    END,
    (ctx->>'goods_returned')::boolean,
    COALESCE(NEW.rider_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.rider_id END)
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_record_order_status_change ON orders;
CREATE TRIGGER trg_record_order_status_change
  AFTER INSERT OR UPDATE OF status ON orders
  FOR EACH ROW EXECUTE FUNCTION record_order_status_change();

-- History is only ever added to. (Rows go only with their order; clearing a
-- deleted person's id by the foreign keys above stays possible.)
CREATE OR REPLACE FUNCTION keep_order_status_history()
RETURNS TRIGGER AS $$
BEGIN
  IF (NEW.order_id, NEW.from_status, NEW.to_status, NEW.reason_code, NEW.reason, NEW.cash_with, NEW.goods_returned, NEW.created_at)
     IS DISTINCT FROM
     (OLD.order_id, OLD.from_status, OLD.to_status, OLD.reason_code, OLD.reason, OLD.cash_with, OLD.goods_returned, OLD.created_at) THEN
    RAISE EXCEPTION 'order_status_history rows cannot be changed';
  END IF;
  -- A person's id may only be cleared (their account was removed), never swapped.
  IF (NEW.actor_id IS NOT NULL AND NEW.actor_id IS DISTINCT FROM OLD.actor_id)
     OR (NEW.approved_by IS NOT NULL AND NEW.approved_by IS DISTINCT FROM OLD.approved_by)
     OR (NEW.rider_id IS NOT NULL AND NEW.rider_id IS DISTINCT FROM OLD.rider_id)
     OR NEW.actor_role IS DISTINCT FROM OLD.actor_role THEN
    RAISE EXCEPTION 'order_status_history rows cannot be changed';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_keep_order_status_history ON order_status_history;
CREATE TRIGGER trg_keep_order_status_history
  BEFORE UPDATE ON order_status_history
  FOR EACH ROW EXECUTE FUNCTION keep_order_status_history();

ALTER TABLE riders ADD COLUMN IF NOT EXISTS location_heartbeat_since TIMESTAMPTZ;

-- A rider who forgot the password asked the office for a new one (rider app,
-- sign-in screen). Cleared when the password is changed.
ALTER TABLE riders ADD COLUMN IF NOT EXISTS password_reset_requested_at TIMESTAMPTZ;

ALTER TABLE order_status_history ENABLE ROW LEVEL SECURITY;
