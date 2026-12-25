// ============================================================================
// RESTAURANT STOREFRONT CONTROLLER (restaurant-authed)
// Catalog browse (quality tiers), delivery settings, and order placement into
// the unified orders pipeline (so riders + accounting stay combined).
// ============================================================================

import { asCaughtError } from '../utils/caughtError';
import { Request, Response } from 'express';
import { slotAvailabilitySql } from '../utils/timeSlots';
import { query } from '../config/database';
import { asyncHandler } from '../middleware';
import { successResponse, createdResponse, errorResponse } from '../utils/response';
import { hasQualityCatalogColumns } from '../config/productSchema';
import { hasCatalogV2Columns } from '../config/catalogV2Schema';
import { hasRestaurantOrderColumns } from '../config/orderSchema';
import { hasRestaurantDeliveryColumns } from '../config/restaurantSchema';
import { hasTimeSlotBookings } from '../config/timeSlotSchema';
import { emitOrderEventToAdmins } from '../config/socket';
import { placeRestaurantOrder, getRestaurantDelivery } from '../utils/restaurantOrders';
import { checkoutReply, findCheckoutOrder } from '../utils/orderCheckout';
import logger from '../utils/logger';
import { pktDateString, weekdayOfDate } from '../utils/businessTime';

/** GET /api/restaurant/categories — restaurant categories in the restaurant's city. */
export const getRestaurantCategories = asyncHandler(async (req: Request, res: Response) => {
  if (!(await hasQualityCatalogColumns())) return successResponse(res, [], 'Categories');
  // City-bound: a restaurant only ever sees its own city's catalog. Filtering on
  // city_id = NULL (no city) returns nothing, which is the correct safe default.
  const cityId = req.restaurant!.city_id;
  const result = await query(
    `SELECT c.id, c.name_ur, c.name_en, c.slug, c.icon_url, c.image_url, c.display_order,
            COUNT(p.id) FILTER (WHERE p.is_active = TRUE AND p.available_for_restaurants = TRUE) AS product_count
       FROM categories c
       LEFT JOIN products p ON c.id = p.category_id
      WHERE c.is_active = TRUE AND c.available_for_restaurants = TRUE AND c.city_id = $1
      GROUP BY c.id
      ORDER BY c.display_order ASC, c.name_en ASC`,
    [cityId]
  );
  return successResponse(res, result.rows, 'Categories');
});

/** GET /api/restaurant/products?category= — restaurant products with quality prices. */
export const getRestaurantProducts = asyncHandler(async (req: Request, res: Response) => {
  if (!(await hasQualityCatalogColumns())) return successResponse(res, [], 'Products');
  const v2 = await hasCatalogV2Columns();
  // City-bound: only the restaurant's own city catalog (NULL city → empty).
  const cityId = req.restaurant!.city_id;
  const params: unknown[] = [cityId];
  // Catalog v2: a B/C tier is shown to restaurants only when its restaurant
  // enable flag is on (NULL price => "not offered" on the client). Explicit
  // restaurant fraction prices are surfaced; restaurant_enabled_a lets the client
  // gate the A tier. The product is hidden entirely when no restaurant tier is on.
  const priceCols = v2
    ? `CASE WHEN p.restaurant_enabled_b THEN p.price_b END AS price_b,
       CASE WHEN p.restaurant_enabled_c THEN p.price_c END AS price_c,
       CASE WHEN p.restaurant_enabled_a THEN p.restaurant_price_a END AS restaurant_price_a,
       CASE WHEN p.restaurant_enabled_b THEN p.restaurant_price_b END AS restaurant_price_b,
       CASE WHEN p.restaurant_enabled_c THEN p.restaurant_price_c END AS restaurant_price_c,
       p.restaurant_enabled_a,
       p.restaurant_half_kg_price_a, p.restaurant_quarter_kg_price_a, p.restaurant_half_dozen_price_a,
       p.restaurant_half_kg_price_b, p.restaurant_quarter_kg_price_b, p.restaurant_half_dozen_price_b,
       p.restaurant_half_kg_price_c, p.restaurant_quarter_kg_price_c, p.restaurant_half_dozen_price_c,`
    : `p.price_b, p.price_c,
       p.restaurant_price_a, p.restaurant_price_b, p.restaurant_price_c,`;
  let sql = `
    SELECT p.id, p.name_ur, p.name_en, p.slug,
           p.price,
           ${priceCols}
           -- What a restaurant can actually order = on hand − already reserved by
           -- other orders (the consumer catalogue has always shown it this way).
           -- Showing the raw on-hand figure advertised stock that the order then
           -- failed on at checkout. to_jsonb: works before the reserve columns exist.
           GREATEST(0, p.stock_quantity   - COALESCE((to_jsonb(p)->>'reserved_quantity')::numeric, 0))   AS stock_quantity,
           GREATEST(0, p.stock_quantity_b - COALESCE((to_jsonb(p)->>'reserved_quantity_b')::numeric, 0)) AS stock_quantity_b,
           GREATEST(0, p.stock_quantity_c - COALESCE((to_jsonb(p)->>'reserved_quantity_c')::numeric, 0)) AS stock_quantity_c,
           p.allow_half_kg, p.allow_quarter_kg,
           p.unit_type, p.unit_value, p.primary_image, p.images,
           p.short_description, p.description_en,
           c.name_en AS category_name, c.slug AS category_slug, p.category_id
      FROM products p
      JOIN categories c ON p.category_id = c.id
     WHERE p.is_active = TRUE AND p.available_for_restaurants = TRUE AND p.city_id = $1`;
  if (v2) {
    sql += ` AND (p.restaurant_enabled_a OR p.restaurant_enabled_b OR p.restaurant_enabled_c)`;
  }
  if (typeof req.query.category === 'string' && req.query.category) {
    params.push(req.query.category);
    sql += ` AND p.category_id = $${params.length}`;
  }
  sql += ` ORDER BY p.order_count DESC, p.created_at DESC`;
  const result = await query(sql, params);
  return successResponse(res, result.rows, 'Products');
});

/** GET /api/restaurant/delivery — the restaurant's effective delivery settings. */
export const getRestaurantDeliverySettings = asyncHandler(async (req: Request, res: Response) => {
  const r = await query(
    `SELECT free_delivery_threshold, delivery_base_charge FROM restaurants WHERE id = $1`,
    [req.restaurant!.id]
  );
  const conf = await getRestaurantDelivery(r.rows[0] || {});
  return successResponse(
    res,
    {
      base_charge: conf.baseCharge,
      free_delivery_threshold: conf.freeThreshold,
      urgent_charge: conf.urgentCharge,
      urgent_eta: conf.urgentEta,
      slot_cutoff_percent: conf.slotCutoffPercent,
    },
    'Delivery settings'
  );
});

/**
 * POST /api/restaurant/profile/front-image — upload the restaurant's storefront
 * photo. Updates the master row (shows everywhere) and returns the URL so the
 * checkout can snapshot it onto the order. Image already pushed to storage by the
 * upload middleware (req.file.url).
 */
export const updateRestaurantFrontImage = asyncHandler(async (req: Request, res: Response) => {
  if (!(await hasRestaurantDeliveryColumns())) {
    return errorResponse(res, 'Profile image is being set up. Please try again shortly.', 503);
  }
  const url = (req.file as any)?.url as string | undefined;
  if (!url) {
    return errorResponse(res, 'Image upload failed. Please try again.', 400);
  }
  await query(`UPDATE restaurants SET front_image_url = $1, updated_at = NOW() WHERE id = $2`, [
    url,
    req.restaurant!.id,
  ]);
  return successResponse(res, { front_image_url: url }, 'Front image updated');
});

/** GET /api/restaurant/time-slots?date=YYYY-MM-DD — active restaurant slots for the day. */
export const getRestaurantTimeSlots = asyncHandler(async (req: Request, res: Response) => {
  if (!(await hasRestaurantDeliveryColumns())) return successResponse(res, [], 'Time slots');
  const dateStr = typeof req.query.date === 'string' ? req.query.date : '';
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
  // Weekday of the requested date, or of today in Pakistan (server is UTC).
  const dayOfWeek = weekdayOfDate(validDate ? dateStr : pktDateString());

  // Availability is per (slot, date) once the counter table exists; otherwise
  // fall back to the legacy global counter.
  const perDate = await hasTimeSlotBookings();
  const bookedExpr = perDate ? 'COALESCE(tsb.booked_count, 0)' : 'ts.booked_orders';
  const join = perDate
    ? `LEFT JOIN time_slot_bookings tsb ON tsb.time_slot_id = ts.id AND tsb.delivery_date = COALESCE($2::date, (NOW() AT TIME ZONE 'Asia/Karachi')::date)`
    : '';
  const params: unknown[] = perDate ? [dayOfWeek, validDate ? dateStr : null] : [dayOfWeek];
  // The restaurant's own city's slots only (A30).
  params.push(req.restaurant!.city_id ?? null);
  const result = await query(
    `SELECT ts.id, ts.slot_name, ts.start_time, ts.end_time,
            ts.is_free_delivery_slot, ts.is_express_slot,
            ${slotAvailabilitySql(bookedExpr)}
       FROM time_slots ts
       ${join}
      WHERE ts.status = 'available' AND ts.audience = 'restaurant'
        AND (ts.city_id = $${params.length}::uuid OR ts.city_id IS NULL)
        AND (ts.applicable_days IS NULL OR $1 = ANY(ts.applicable_days))
      ORDER BY ts.start_time ASC`,
    params
  );
  return successResponse(res, result.rows, 'Time slots');
});

/**
 * POST /api/restaurant/orders — place a restaurant order (server-authoritative
 * quality + unit pricing) into the unified orders pipeline.
 */
export const createRestaurantOrder = asyncHandler(async (req: Request, res: Response) => {
  if (
    !(await hasRestaurantOrderColumns()) ||
    !(await hasQualityCatalogColumns()) ||
    !(await hasRestaurantDeliveryColumns())
  ) {
    return errorResponse(res, 'Restaurant ordering is being set up. Please try again shortly.', 503);
  }

  const { items, customer_notes, time_slot_id, requested_delivery_date, urgent_delivery, address, latitude, longitude, front_image_url, checkout_id, content_tag } = req.body;

  let order;
  let restaurant;
  let duplicate = false;
  try {
    ({ order, restaurant, duplicate } = await placeRestaurantOrder(req.restaurant!.id, items, {
      customerNotes: customer_notes,
      timeSlotId: time_slot_id || null,
      requestedDeliveryDate: requested_delivery_date || null,
      isUrgent: urgent_delivery === true || urgent_delivery === 'true',
      address: address ?? undefined,
      lat: latitude != null && latitude !== '' ? Number(latitude) : undefined,
      lng: longitude != null && longitude !== '' ? Number(longitude) : undefined,
      frontImageUrl: front_image_url ?? undefined,
      checkoutId: checkout_id,
      contentTag: content_tag,
    }));
  } catch (errCaught: unknown) {
    const err = asCaughtError(errCaught);
    if (err?.http === 400) return errorResponse(res, err.message, 400);
    throw err;
  }

  // A repeat of an order placed moments ago (double tap / retry): answer
  // with the order that already exists — no second order, no second alert.
  if (duplicate) {
    logger.info('Restaurant order repeat ignored', { orderId: order.id, restaurantId: restaurant.id });
    return successResponse(res, { ...order, already_placed: true }, 'Order placed');
  }

  logger.info('Restaurant order placed', { orderId: order.id, restaurantId: restaurant.id });
  emitOrderEventToAdmins(order.id, 'order:new', {
    orderId: order.id,
    orderNumber: order.order_number,
    status: order.status,
    totalAmount: parseFloat(order.total_amount),
    source: 'restaurant',
    message: `New restaurant order #${order.order_number} from ${restaurant.business_name}`,
  });

  return createdResponse(res, order, 'Order placed');
});

/** GET /api/restaurant/orders/checkout/:checkoutId — did this checkout already become an order? */
export const getRestaurantCheckoutOrder = asyncHandler(async (req: Request, res: Response) => {
  const found = await findCheckoutOrder(req.restaurant!.id, req.params.checkoutId);
  return successResponse(res, found ? checkoutReply(found) : { order: null }, 'Checkout');
});

/** GET /api/restaurant/orders — the restaurant's own orders. */
export const getRestaurantOrders = asyncHandler(async (req: Request, res: Response) => {
  if (!(await hasRestaurantOrderColumns())) return successResponse(res, [], 'Orders');
  const result = await query(
    `SELECT o.id, o.order_number, o.status, o.subtotal, o.delivery_charge, o.total_amount,
            o.created_at, o.placed_at,
            -- When it will come (the list only showed when it was placed).
            o.requested_delivery_date::text AS requested_delivery_date,
            to_char(ts.start_time, 'HH24:MI') AS slot_start, to_char(ts.end_time, 'HH24:MI') AS slot_end,
            COALESCE(json_agg(json_build_object(
              'product_name', oi.product_name, 'quantity', oi.quantity, 'unit', oi.unit,
              'quality', oi.quality, 'unit_price', oi.unit_price, 'total_price', oi.total_price
            )) FILTER (WHERE oi.id IS NOT NULL), '[]') AS items
       FROM orders o
       LEFT JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN time_slots ts ON ts.id = o.time_slot_id
      WHERE o.restaurant_id = $1
      GROUP BY o.id, ts.id
      ORDER BY o.created_at DESC
      LIMIT 100`,
    [req.restaurant!.id]
  );
  return successResponse(res, result.rows, 'Orders');
});
