-- 79: items stuck as "out of stock" although they have stock.
-- Selling the last of a Quality-A item set stock_status = 'out_of_stock'; new
-- stock (a purchase, a correction, a quality conversion) raised the quantity
-- but left that flag, and the cart and the checkout refused the item. They now
-- go by the quantity and every stock change keeps the flag in step; this puts
-- the flag right on the rows that were already stuck. Only that flag changes:
-- an item switched off on purpose (is_active, consumer_enabled_*) stays off,
-- and an item with no stock stays out of stock. Safe to run again.
DO $$
DECLARE
  n INTEGER;
BEGIN
  UPDATE products SET stock_status = 'active'
   WHERE stock_status = 'out_of_stock' AND stock_quantity > 0;
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'products: % restocked item(s) no longer marked out of stock', n;
END $$;
