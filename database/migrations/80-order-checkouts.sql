-- 80: one checkout = one order. On a weak signal the answer to "Place Order"
-- can be lost although the order was saved; pressing the button again rebuilt
-- the cart and placed a SECOND order. The website and the app now give every
-- checkout its own id and send it with the order. This table remembers which
-- order that id became, so a repeat is answered with the same order.
--
-- The row is written in the SAME transaction as the order: either both exist
-- or neither does. owner_id is the customer (users.id) or, for a restaurant
-- order, the restaurant (restaurants.id); for an order the office types in, the
-- staff member (users.id). An Atta Chakki request uses atta_request_id. content_tag is the client's own
-- short mark of what it sent (items, address, time), so it can tell "the same
-- order again" from "the cart was changed since". Clients that send no id
-- (older app versions) get no row and order exactly as before.
-- Safe to run again.
CREATE TABLE IF NOT EXISTS order_checkouts (
  owner_id    UUID        NOT NULL,
  checkout_id UUID        NOT NULL,
  order_id    UUID        REFERENCES orders(id) ON DELETE CASCADE,
  atta_request_id UUID    REFERENCES atta_requests(id) ON DELETE CASCADE,
  content_tag VARCHAR(64),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner_id, checkout_id),
  CONSTRAINT order_checkouts_one_target CHECK (num_nonnulls(order_id, atta_request_id) = 1)
);
CREATE INDEX IF NOT EXISTS idx_order_checkouts_order ON order_checkouts (order_id);
CREATE INDEX IF NOT EXISTS idx_order_checkouts_atta ON order_checkouts (atta_request_id);

-- RLS like every other table (migration 76 also installs a trigger for this,
-- but Supabase may refuse event triggers).
ALTER TABLE order_checkouts ENABLE ROW LEVEL SECURITY;
