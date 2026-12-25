// ============================================================================
// REQUEST VALIDATION MIDDLEWARE
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import Joi, { ObjectSchema, ValidationError as JoiValidationError } from 'joi';
import { ENABLED_PAYMENT_METHODS } from '../config/payments';
import { ValidationError } from './errorHandler';
import { isCodeEntryMode } from '../config/otpProvider';
import { goodsDueSchema, riderSyncIssueSchema, statusChangeFields } from './orderStatusSchemas';
import { isRealIsoDate } from '../utils/isoDate';

/** A delivery date: YYYY-MM-DD that is a real calendar day ('2026-02-30' was a 500 — N2). */
const deliveryDay = () => Joi.string()
  .pattern(/^\d{4}-\d{2}-\d{2}$/)
  .custom((v: string, h) => (isRealIsoDate(v) ? v : h.error('any.invalid')))
  .messages({ 'any.invalid': 'Please choose a valid delivery date.', 'string.pattern.base': 'Please choose a valid delivery date.' });

// Validation source types
type ValidationSource = 'body' | 'query' | 'params' | 'headers' | 'cookies';

// Validation middleware factory
export const validate = (
  schema: ObjectSchema,
  source: ValidationSource = 'body'
) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const dataToValidate = req[source];
    
    const { error, value } = schema.validate(dataToValidate, {
      abortEarly: false,
      stripUnknown: true,
      allowUnknown: source === 'headers',
    });
    
    if (error) {
      const errors = formatJoiErrors(error);
      next(new ValidationError('Validation failed', errors));
      return;
    }
    
    // Replace request data with validated value
    req[source] = value;
    next();
  };
};

// Format Joi errors. The rejected value is NOT sent back or logged: a
// mistyped password / PIN is usually one key away from the real one, and the
// error went to the server log and back to the client (crash reporters, proxy
// logs). Joi's own messages can quote the value too ("with value ..."), so it
// is cut out of the message as well.
const formatJoiErrors = (error: JoiValidationError): { field: string; message: string }[] => {
  return error.details.map((detail) => {
    const raw = detail.context?.value;
    let message = detail.message;
    // (Short values / numbers are left: cutting "1" would also cut "10" out
    // of "must be at least 10".)
    if (typeof raw === 'string' && raw.length >= 3) {
      message = message.split(String(raw)).join('…');
    }
    return { field: detail.path.join('.'), message };
  });
};

// Common validation schemas
export const commonSchemas = {
  // UUID validation
  uuid: Joi.string().uuid(),
  
  // Phone number validation (Pakistani)
  phone: Joi.string().pattern(/^(\+92|0)[0-9]{10}$/).messages({
    'string.pattern.base': 'Phone number must be a valid Pakistani number (e.g., +923001234567 or 03001234567)',
  }),
  
  // Email validation
  email: Joi.string().email().lowercase().trim(),
  
  // Password validation
  password: Joi.string()
    .min(8)
    .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
    .messages({
      'string.min': 'Password must be at least 8 characters',
      'string.pattern.base': 'Password must contain at least one uppercase letter, one lowercase letter, and one number',
    }),
  
  // Name validation
  name: Joi.string().min(2).max(100).trim(),
  
  // Coordinate validation
  latitude: Joi.number().min(-90).max(90),
  longitude: Joi.number().min(-180).max(180),
  
  // Price validation
  price: Joi.number().min(0).max(999999.99),
  
  // Quantity validation
  quantity: Joi.number().integer().min(1).max(9999),
  
  // Pagination
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
  
  // Sorting (clients send name_en/name_ur; the controller maps them to columns)
  sortBy: Joi.string().valid('created_at', 'price', 'name', 'name_en', 'name_ur', 'popularity'),
  sortOrder: Joi.string().valid('asc', 'desc').default('desc'),
  
  // Search
  search: Joi.string().min(1).max(100).trim(),
};

const otpCodeField = Joi.string().length(6).pattern(/^\d{6}$/).required().messages({
  'string.length': 'OTP must be exactly 6 digits',
  'string.pattern.base': 'OTP must contain only digits',
  'any.required': 'OTP code is required',
});

const idTokenField = Joi.string().min(100).messages({
  'string.min': 'Invalid verification token',
  'any.required': 'Verification token is required',
});

// In code-entry modes (bypass OR backend-generated OTP) clients send
// { phone, code }; an idToken is still accepted so app builds from the
// Firebase era keep working during the switch-over.
function buildVerifyLoginSchema(): ObjectSchema {
  if (isCodeEntryMode()) {
    return Joi.object({
      phone: commonSchemas.phone,
      code: otpCodeField.optional(),
      idToken: idTokenField,
    })
      .xor('code', 'idToken')
      .with('code', 'phone');
  }
  return Joi.object({
    idToken: idTokenField.required(),
  });
}

// The pass handed out by /auth/verify-otp (sign-up and PIN reset only). When
// it is there it wins over a code sent along with it.
const verificationTokenField = Joi.string().max(2000);

function buildVerifyRegisterSchema(): ObjectSchema {
  const profileFields = {
    full_name: commonSchemas.name.required(),
    email: commonSchemas.email,
    password: commonSchemas.password.optional(),
  };
  if (isCodeEntryMode()) {
    return Joi.object({
      phone: commonSchemas.phone,
      code: otpCodeField.optional(),
      idToken: idTokenField,
      verificationToken: verificationTokenField,
      ...profileFields,
    })
      .or('code', 'idToken', 'verificationToken')
      .oxor('code', 'idToken')
      .with('code', 'phone');
  }
  return Joi.object({
    idToken: idTokenField.required(),
    ...profileFields,
  });
}

function buildResetPinConfirmSchema(): ObjectSchema {
  const newPinField = Joi.string().length(4).pattern(/^\d{4}$/).required().messages({
    'string.length': 'PIN must be exactly 4 digits',
    'string.pattern.base': 'PIN must contain only digits (0-9)',
  });
  if (isCodeEntryMode()) {
    return Joi.object({
      phone: commonSchemas.phone,
      code: otpCodeField.optional(),
      idToken: idTokenField,
      verificationToken: verificationTokenField,
      newPin: newPinField,
    })
      .or('code', 'idToken', 'verificationToken')
      .oxor('code', 'idToken')
      .with('code', 'phone');
  }
  return Joi.object({
    idToken: idTokenField.required(),
    newPin: newPinField,
  });
}

// Auth validation schemas
export const authSchemas = {
  sendOtp: Joi.object({
    phone: commonSchemas.phone.required(),
    // Backend-OTP mode: default is WhatsApp-first with SMS fallback; an
    // explicit 'sms' means the user tapped "Send via SMS instead".
    channel: Joi.string().valid('whatsapp', 'sms'),
  }),

  verifyOtp: Joi.object({
    phone: commonSchemas.phone.required(),
    code: otpCodeField,
    purpose: Joi.string().valid('register', 'reset_pin').required(),
  }),

  get verifyLogin() {
    return buildVerifyLoginSchema();
  },

  get verifyRegister() {
    return buildVerifyRegisterSchema();
  },

  register: Joi.object({
    phone: commonSchemas.phone.required(),
    full_name: commonSchemas.name.required(),
    email: commonSchemas.email,
    password: commonSchemas.password.required(),
  }),
  
  login: Joi.object({
    phone: commonSchemas.phone.required(),
    password: Joi.string().required(),
  }),

  // Rider app sign-in: only that both are there (the rider app sends digits
  // only, e.g. 923001234567 — the handler normalises the number). A missing
  // phone used to throw inside the handler → 500 (G37).
  riderLogin: Joi.object({
    phone: Joi.string().trim().min(10).max(20).required(),
    password: Joi.string().max(200).required(),
  }),

  // Rider password reset by one-time code (only live while real codes are sent).
  riderForgotStart: Joi.object({
    phone: commonSchemas.phone.required(),
    channel: Joi.string().valid('whatsapp', 'sms'),
  }),
  riderForgotReset: Joi.object({
    phone: commonSchemas.phone.required(),
    code: otpCodeField,
    newPassword: Joi.string().min(8).max(128).required().messages({
      'string.min': 'Password must be at least 8 characters',
      'string.max': 'Password is too long',
      'any.required': 'New password is required',
    }),
  }),
  
  // Website sends an EMPTY body — its refresh token lives in an HttpOnly
  // cookie that the controller reads via getRefreshTokenFromRequest. Requiring
  // a body token here would 400 every cookie-mode refresh and force-log-out
  // browser sessions as soon as the access token expires. Mobile/admin still
  // send the token in the body; a missing token everywhere yields the
  // controller's own 401.
  refresh: Joi.object({
    refreshToken: Joi.string(),
    refresh_token: Joi.string(),
  }),
  
  changePassword: Joi.object({
    currentPassword: Joi.string(),
    current_password: Joi.string(),
    newPassword: commonSchemas.password,
    new_password: commonSchemas.password,
  })
    .or('currentPassword', 'current_password')
    .or('newPassword', 'new_password'),

  // ─── 4-digit PIN flow ──────────────────────────────────────────────────
  // Common shape: PIN is exactly 4 digits, no other characters.
  pinStatus: Joi.object({
    phone: commonSchemas.phone.required(),
  }),

  setPin: Joi.object({
    pin: Joi.string().length(4).pattern(/^\d{4}$/).required().messages({
      'string.length': 'PIN must be exactly 4 digits',
      'string.pattern.base': 'PIN must contain only digits (0-9)',
      'any.required': 'PIN is required',
    }),
    // Required when the account already has a PIN (change-vs-set proof).
    current_pin: Joi.string().length(4).pattern(/^\d{4}$/).optional().messages({
      'string.length': 'Current PIN must be exactly 4 digits',
      'string.pattern.base': 'Current PIN must contain only digits (0-9)',
    }),
  }),

  // Used both for normal PIN login and for the in-session re-auth at
  // checkout (only `pin` matters there but we still take phone for the
  // login case so we can look up the user without an active token).
  verifyPin: Joi.object({
    phone: commonSchemas.phone.required(),
    pin: Joi.string().length(4).pattern(/^\d{4}$/).required().messages({
      'string.length': 'PIN must be exactly 4 digits',
      'string.pattern.base': 'PIN must contain only digits (0-9)',
    }),
  }),

  get resetPinConfirm() {
    return buildResetPinConfirmSchema();
  },
};

// Selling price must be strictly positive — a cleared PriceManager field used
// to save price 0 (CHECK allows >= 0) and list the product at Rs. 0.
const positivePrice = Joi.number().greater(0).max(999999.99).messages({
  'number.greater': 'Price must be greater than 0',
});

// An optional price box: blank (null / '') = automatic or not offered, but
// never 0. A 0 used to be stored, and the price resolver treats 0 as a real
// price — that ½ kg / Quality B / restaurant unit sold for Rs. 0 (B37).
const optionalPositivePrice = () =>
  Joi.number().greater(0).max(999999.99).allow(null, '').optional().messages({
    'number.greater': '{{#label}} must be greater than 0 (leave it blank instead)',
  });

// Product validation schemas
const fractionPrice = optionalPositivePrice;
const CATALOG_V2_PRODUCT_FIELDS = {
  consumer_enabled_a: Joi.boolean().optional(),
  consumer_enabled_b: Joi.boolean().optional(),
  consumer_enabled_c: Joi.boolean().optional(),
  restaurant_enabled_a: Joi.boolean().optional(),
  restaurant_enabled_b: Joi.boolean().optional(),
  restaurant_enabled_c: Joi.boolean().optional(),
  half_kg_price_b: fractionPrice(),
  quarter_kg_price_b: fractionPrice(),
  half_dozen_price_b: fractionPrice(),
  half_kg_price_c: fractionPrice(),
  quarter_kg_price_c: fractionPrice(),
  half_dozen_price_c: fractionPrice(),
  restaurant_half_kg_price_a: fractionPrice(),
  restaurant_quarter_kg_price_a: fractionPrice(),
  restaurant_half_dozen_price_a: fractionPrice(),
  restaurant_half_kg_price_b: fractionPrice(),
  restaurant_quarter_kg_price_b: fractionPrice(),
  restaurant_half_dozen_price_b: fractionPrice(),
  restaurant_half_kg_price_c: fractionPrice(),
  restaurant_quarter_kg_price_c: fractionPrice(),
  restaurant_half_dozen_price_c: fractionPrice(),
};

export const productSchemas = {
  list: Joi.object({
    category: commonSchemas.uuid,
    search: commonSchemas.search,
    minPrice: commonSchemas.price,
    maxPrice: commonSchemas.price,
    page: commonSchemas.page,
    // Storefront "Shop All" / category pages pull the full catalog in one go;
    // allow a large page so adding many products never truncates the listing.
    limit: Joi.number().integer().min(1).max(2000).default(20),
    sortBy: commonSchemas.sortBy,
    sortOrder: commonSchemas.sortOrder,
    featured: Joi.boolean(),
    inStock: Joi.boolean(),
    // Up to 100 product ids, comma-separated (restoring a saved cart).
    ids: Joi.string().pattern(/^[0-9a-fA-F-]{36}(,[0-9a-fA-F-]{36}){0,99}$/).messages({
      'string.pattern.base': 'ids must be up to 100 product ids separated by commas',
    }),
    // City scope — MUST be allowed, else stripUnknown deletes it and the
    // listing leaks products from every city (resolvePublicCityId reads it).
    city_id: commonSchemas.uuid,
    city: Joi.string().max(100),
  }),
  search: Joi.object({
    q: commonSchemas.search,
    page: commonSchemas.page,
    limit: commonSchemas.limit,
    city_id: commonSchemas.uuid,
    city: Joi.string().max(100),
  }),
  limitOnly: Joi.object({
    limit: commonSchemas.limit,
    city_id: commonSchemas.uuid,
    city: Joi.string().max(100),
  }),
  related: Joi.object({
    limit: commonSchemas.limit.default(8),
    city_id: commonSchemas.uuid,
    city: Joi.string().max(100),
  }),
  
  create: Joi.object({
    name_ur: Joi.string().min(2).max(255).allow('', null),
    name_en: Joi.string().min(2).max(255).required(),
    category_id: commonSchemas.uuid.required(),
    subcategory_id: commonSchemas.uuid,
    price: positivePrice.required(),
    compare_at_price: commonSchemas.price.allow(null, 0),
    // Optional per-unit overrides. NULL => derive from `price`.
    half_kg_price: optionalPositivePrice(),
    quarter_kg_price: optionalPositivePrice(),
    half_dozen_price: optionalPositivePrice(),
    unit_type: Joi.string().valid('kg', 'gram', 'piece', 'dozen', 'liter', 'ml', 'pack').default('kg'),
    unit_value: Joi.number().positive().default(1),
    description_ur: Joi.string().allow('', null),
    description_en: Joi.string().allow('', null),
    is_active: Joi.boolean().default(true),
    is_featured: Joi.boolean().default(false),
    is_new_arrival: Joi.boolean().default(false),
    is_variable_weight: Joi.boolean().default(false),
    variable_weight_note: Joi.string().allow('', null).max(1000).optional(),
    allow_half_kg: Joi.boolean().optional(),
    allow_quarter_kg: Joi.boolean().optional(),
    tags: Joi.array().items(Joi.string().trim().min(1).max(100)).optional(),
    // Quality tiers. Stock is intentionally not accepted here; product create
    // starts at 0 and inventory is added through the stock/finance flow.
    price_b: optionalPositivePrice(),
    price_c: optionalPositivePrice(),
    available_for_restaurants: Joi.boolean().optional(),
    restaurant_price_a: optionalPositivePrice(),
    restaurant_price_b: optionalPositivePrice(),
    restaurant_price_c: optionalPositivePrice(),
    // Catalog v2 (migration 37). Without these keys stripUnknown silently
    // dropped them: "Allow for restaurants" / "Allow for consumers" per quality
    // and every B/C + restaurant fraction price never saved — so the
    // restaurant shop stayed empty.
    ...CATALOG_V2_PRODUCT_FIELDS,
  }),

  update: Joi.object({
    name_ur: Joi.string().min(2).max(255).allow('', null),
    name_en: Joi.string().min(2).max(255),
    // Images the admin form wants to keep (JSON string from multipart, or an
    // array). Must be allowed here, else stripUnknown drops it silently.
    existing_images: Joi.alternatives().try(
      Joi.string().max(5000),
      Joi.array().items(Joi.string().max(1000)).max(5)
    ).optional(),
    category_id: commonSchemas.uuid,
    subcategory_id: commonSchemas.uuid,
    price: positivePrice,
    compare_at_price: commonSchemas.price.allow(null, 0),
    half_kg_price: optionalPositivePrice(),
    quarter_kg_price: optionalPositivePrice(),
    half_dozen_price: optionalPositivePrice(),
    price_b: optionalPositivePrice(),
    price_c: optionalPositivePrice(),
    available_for_restaurants: Joi.boolean().optional(),
    restaurant_price_a: optionalPositivePrice(),
    restaurant_price_b: optionalPositivePrice(),
    restaurant_price_c: optionalPositivePrice(),
    // Catalog v2 (migration 37). Without these keys stripUnknown silently
    // dropped them: "Allow for restaurants" / "Allow for consumers" per quality
    // and every B/C + restaurant fraction price never saved — so the
    // restaurant shop stayed empty.
    ...CATALOG_V2_PRODUCT_FIELDS,
    unit_type: Joi.string().valid('kg', 'gram', 'piece', 'dozen', 'liter', 'ml', 'pack'),
    unit_value: Joi.number().positive(),
    description_ur: Joi.string().allow('', null),
    description_en: Joi.string().allow('', null),
    is_active: Joi.boolean(),
    is_featured: Joi.boolean(),
    is_new_arrival: Joi.boolean(),
    is_variable_weight: Joi.boolean(),
    variable_weight_note: Joi.string().allow('', null).max(1000).optional(),
    allow_half_kg: Joi.boolean().optional(),
    allow_quarter_kg: Joi.boolean().optional(),
    tags: Joi.array().items(Joi.string().trim().min(1).max(100)).optional(),
  }),
};

// Cart validation schemas
export const cartSchemas = {
  addItem: Joi.object({
    product_id: commonSchemas.uuid.required(),
    quantity: commonSchemas.quantity.required(),
    city_id: commonSchemas.uuid.required(),
    unit: Joi.string().valid('full', 'half_kg', 'quarter_kg', 'half_dozen').default('full'),
    quality: Joi.string().valid('A', 'B', 'C').default('A'),
    special_instructions: Joi.string().max(500),
  }),

  // POST /api/cart/sync — atomic replace of the server cart.
  sync: Joi.object({
    city_id: commonSchemas.uuid.required(),
    items: Joi.array()
      .items(
        Joi.object({
          product_id: commonSchemas.uuid.required(),
          quantity: commonSchemas.quantity.required(),
          unit: Joi.string().valid('full', 'half_kg', 'quarter_kg', 'half_dozen').default('full'),
          quality: Joi.string().valid('A', 'B', 'C').default('A'),
        })
      )
      .min(1)
      .max(100)
      .required(),
  }),
  
  updateItem: Joi.object({
    quantity: commonSchemas.quantity.required(),
  }),
  
  removeItem: Joi.object({
    product_id: commonSchemas.uuid.required(),
  }),
  
  deliveryCharge: Joi.object({
    time_slot_id: commonSchemas.uuid,
  }),
};

// Address validation schemas — multipart form sends strings; coerce booleans/numbers.
const formBoolean = Joi.boolean().truthy('true', '1', 1).falsy('false', '0', 0);
const formNumber = Joi.number().empty('').allow(null);

export const addressSchemas = {
  create: Joi.object({
    address_type: Joi.string().valid('home', 'work', 'office', 'other').default('home'),
    written_address: Joi.string().min(5).max(500).required(),
    landmark: Joi.string().allow('').max(255).default(''),
    latitude: formNumber.optional(),
    longitude: formNumber.optional(),
    area_name: Joi.string().max(255).allow('').default('N/A'),
    // No hard-coded city: when a client omits it the controller derives it
    // from the selected service city (?city_id / ?city) instead of 'Gujrat'.
    city: Joi.string().max(100).allow('').optional(),
    province: Joi.string().max(100).default('Punjab'),
    postal_code: Joi.string().max(20).allow('').empty(''),
    is_default: formBoolean.default(false),
    delivery_instructions: Joi.string().max(1000).allow('').empty(''),
    location_accuracy: formNumber.optional(),
  }).prefs({ convert: true }),
  
  update: Joi.object({
    address_type: Joi.string().valid('home', 'work', 'office', 'other'),
    written_address: Joi.string().min(5).max(500),
    landmark: Joi.string().allow('').max(255),
    latitude: commonSchemas.latitude.optional().allow(null),
    longitude: commonSchemas.longitude.optional().allow(null),
    area_name: Joi.string().max(255),
    city: Joi.string().max(100),
    province: Joi.string().max(100),
    postal_code: Joi.string().max(20),
    is_default: Joi.boolean(),
    delivery_instructions: Joi.string().max(1000),
    location_accuracy: formNumber.optional(),
  }),
};

// Order validation schemas
// One checkout = one order (utils/orderCheckout.ts). An unusable id is dropped,
// never a reason to refuse the order.
const checkoutRefFields = {
  checkout_id: commonSchemas.uuid.allow(null).optional().failover(null),
  content_tag: Joi.string().max(64).allow(null, '').optional().failover(null),
};

export const orderSchemas = {
  checkoutParam: Joi.object({ checkoutId: commonSchemas.uuid.required() }),

  // GET /api/orders query — clamps page/limit (an unbounded limit was a
  // free heavy-query lever) and whitelists status against the enum.
  list: Joi.object({
    page: commonSchemas.page,
    limit: commonSchemas.limit,
    status: Joi.string().valid(
      'pending', 'confirmed', 'preparing', 'ready_for_pickup',
      'out_for_delivery', 'delivered', 'cancelled', 'refunded'
    ),
    city_id: commonSchemas.uuid,
  }),

  create: Joi.object({
    address_id: commonSchemas.uuid.required(),
    city_id: commonSchemas.uuid.required(),
    urgent_delivery: Joi.boolean().default(false),
    time_slot_id: Joi.when('urgent_delivery', {
      is: true,
      then: Joi.forbidden(),
      otherwise: commonSchemas.uuid.required(),
    }),
    requested_delivery_date: Joi.when('urgent_delivery', {
      is: true,
      then: Joi.forbidden(),
      otherwise: deliveryDay().optional(),
    }),
    // COD only until a payment gateway exists (config/payments.ts).
    payment_method: Joi.string()
      .valid(...ENABLED_PAYMENT_METHODS)
      .default('cash_on_delivery')
      .messages({ 'any.only': 'Only Cash on Delivery is available right now.' }),
    customer_notes: Joi.string().allow('').max(1000),
    ...checkoutRefFields,
  }),

  updateStatus: Joi.object({
    status: Joi.string().valid(
      'pending', 'confirmed', 'preparing', 'ready_for_pickup',
      'out_for_delivery', 'delivered', 'cancelled'
    ).required(),
    ...statusChangeFields,
    goods_returned: Joi.boolean().strict().allow(null),
  }),

  goodsDue: goodsDueSchema,
  
  assignRider: Joi.object({
    rider_id: commonSchemas.uuid.required(),
  }),
};

// Atta request validation schemas
export const attaSchemas = {
  create: Joi.object({
    address_id: commonSchemas.uuid.required(),
    wheat_quality: Joi.string().valid('desi', 'imported', 'mixed').default('desi'),
    wheat_quantity_kg: Joi.number().positive().max(1000).required(),
    wheat_description: Joi.string().max(500),
    flour_type: Joi.string().valid('fine', 'medium', 'coarse').default('fine'),
    special_instructions: Joi.string().max(1000),
    ...checkoutRefFields,
  }),
  
  updateStatus: Joi.object({
    status: Joi.string().valid(
      'pending_pickup', 'picked_up', 'at_mill', 'milling',
      'ready_for_delivery', 'out_for_delivery', 'delivered', 'cancelled'
    ).required(),
  }),
};

// Rider validation schemas
export const riderSchemas = {
  updateLocation: Joi.object({
    latitude: commonSchemas.latitude.required(),
    longitude: commonSchemas.longitude.required(),
    accuracy: Joi.number().min(0).max(10000).optional(),
    timestamp: Joi.number().optional(),
  }),
  
  updateTaskStatus: Joi.object({
    status: Joi.string().valid('in_progress', 'completed', 'failed').required(),
    notes: Joi.string().max(500),
  }),
  
  callRequest: Joi.object({
    order_id: commonSchemas.uuid.required(),
  }),

  syncIssue: riderSyncIssueSchema,
};

// Shareholder portal validation schemas
export const shareholderSchemas = {
  login: Joi.object({
    email: commonSchemas.email.required(),
    password: Joi.string().min(1).max(128).required(),
  }),
};

// Restaurant (B2B) validation schemas
export const restaurantSchemas = {
  register: Joi.object({
    business_name: Joi.string().min(2).max(255).required(),
    owner_name: Joi.string().max(255).allow('', null),
    phone: commonSchemas.phone.required(),
    pin: Joi.string().length(4).pattern(/^\d{4}$/).required().messages({
      'string.length': 'PIN must be exactly 4 digits',
      'string.pattern.base': 'PIN must contain only digits (0-9)',
    }),
    email: commonSchemas.email.allow('', null),
    address: Joi.string().max(1000).allow('', null),
    city: Joi.string().max(120).allow('', null),
    city_id: commonSchemas.uuid.optional().allow(null, ''),
  }),

  login: Joi.object({
    phone: commonSchemas.phone.required(),
    pin: Joi.string().length(4).pattern(/^\d{4}$/).required().messages({
      'string.length': 'PIN must be exactly 4 digits',
      'string.pattern.base': 'PIN must contain only digits (0-9)',
    }),
  }),

  deleteAccountByPin: Joi.object({
    phone: commonSchemas.phone.required(),
    pin: Joi.string().length(4).pattern(/^\d{4}$/).required().messages({
      'string.length': 'PIN must be exactly 4 digits',
      'string.pattern.base': 'PIN must contain only digits (0-9)',
    }),
  }),

  placeOrder: Joi.object({
    items: Joi.array().items(
      Joi.object({
        product_id: commonSchemas.uuid.required(),
        quantity: commonSchemas.quantity.required(),
        unit: Joi.string().valid('full', 'half_kg', 'quarter_kg', 'half_dozen').default('full'),
        quality: Joi.string().valid('A', 'B', 'C').default('A'),
      })
    ).min(1).required(),
    customer_notes: Joi.string().max(1000).allow('', null),
    // Delivery: a slot is required unless urgent delivery is chosen (controller enforces).
    time_slot_id: commonSchemas.uuid.optional().allow(null, ''),
    requested_delivery_date: deliveryDay().optional().allow(null, ''),
    urgent_delivery: Joi.boolean().truthy('true', '1', 1).falsy('false', '0', 0).default(false),
    // Editable restaurant profile (persisted to the master row + snapshot).
    address: Joi.string().max(1000).optional().allow('', null),
    latitude: commonSchemas.latitude.optional().allow(null, ''),
    longitude: commonSchemas.longitude.optional().allow(null, ''),
    front_image_url: Joi.string().uri().max(1000).optional().allow('', null),
    ...checkoutRefFields,
  }),
};

// Admin validation schemas
export const adminSchemas = {
  // SECURITY FIX: Add admin login validation with password requirements
  adminLogin: Joi.object({
    phone: commonSchemas.phone.required(),
    password: Joi.string().min(6).max(128).required().messages({
      'string.min': 'Password must be at least 6 characters',
      'string.max': 'Password must not exceed 128 characters',
      'any.required': 'Password is required',
    }),
    // Second step of the admin login (config/admin2fa.ts); absent on the first call.
    otp: Joi.string().trim().pattern(/^\d{4,8}$/).allow('').optional().messages({
      'string.pattern.base': 'Enter the verification code (digits only)',
    }),
  }),

  // Admin-placed restaurant (WhatsApp) order.
  createRestaurantOrder: Joi.object({
    restaurant_id: commonSchemas.uuid.required(),
    items: Joi.array().items(
      Joi.object({
        product_id: commonSchemas.uuid.required(),
        quantity: commonSchemas.quantity.required(),
        unit: Joi.string().valid('full', 'half_kg', 'quarter_kg', 'half_dozen').default('full'),
        quality: Joi.string().valid('A', 'B', 'C').default('A'),
      })
    ).min(1).required(),
    customer_notes: Joi.string().max(1000).allow('', null),
    ...checkoutRefFields,
  }),

  createProduct: productSchemas.create,
  updateProduct: productSchemas.update,
  
  createWhatsappOrder: Joi.object({
    // The phone is always required (used to find-or-create the customer when no
    // registered account is linked). Either a saved address_id OR a typed
    // address_text must be provided (enforced in the controller).
    whatsapp_number: commonSchemas.phone.required(),
    customer_name: Joi.string().max(255).optional().allow('', null),
    user_id: commonSchemas.uuid.optional().allow(null, ''),
    address_id: commonSchemas.uuid.optional().allow(null, ''),
    address_text: Joi.string().max(1000).optional().allow('', null),
    latitude: commonSchemas.latitude.optional().allow(null, ''),
    longitude: commonSchemas.longitude.optional().allow(null, ''),
    door_picture_url: Joi.string().uri().optional().allow(null, ''),
    items: Joi.array().items(
      Joi.object({
        product_id: commonSchemas.uuid.required(),
        quantity: commonSchemas.quantity.required(),
        unit: Joi.string().valid('full', 'half_kg', 'quarter_kg', 'half_dozen').default('full'),
        quality: Joi.string().valid('A', 'B', 'C').default('A'),
        notes: Joi.string().allow('', null),
        // Complaint-replacement orders may carry an approved per-item price
        // override (validated ≤ live price + approval in the controller).
        override_price: Joi.number().min(0).max(999999.99).optional().allow(null),
      })
    ).min(1).required(),
    urgent_delivery: Joi.boolean().default(false),
    time_slot_id: commonSchemas.uuid.optional().allow(null, ''),
    requested_delivery_date: deliveryDay().optional().allow(null, ''),
    admin_notes: Joi.string().allow('', null),
    // Complaint-replacement flow (controller guards: complaint must match the
    // order + override prices need approval). Without these keys the Joi
    // strip-unknown rule silently dropped them and the flow was dead.
    replacement_for_order_id: commonSchemas.uuid.optional().allow(null, ''),
    complaint_id: commonSchemas.uuid.optional().allow(null, ''),
    ...checkoutRefFields,
  }),

  assignHouseNumber: Joi.object({
    house_number: Joi.string().max(50).required(),
  }),

  updateDeliverySettings: Joi.object({
    base_charge: Joi.number().min(0).max(1000000).optional(),
    free_delivery_threshold: Joi.number().min(0).max(100000000).optional(),
    express_charge: Joi.number().min(0).max(1000000).optional(),
    urgent_charge: Joi.number().min(0).max(1000000).optional(),
    urgent_eta: Joi.string().max(100).optional().allow('', null),
    slot_cutoff_percent: Joi.number().min(0).max(100).optional(),
    // City admins: drop this city's own values and use the global default.
    reset_to_global: Joi.boolean().optional(),
  }),

  updateAttaCharges: Joi.object({
    service_charge: Joi.number().min(0).max(100000).optional(),
    milling_charge_per_kg: Joi.number().min(0).max(10000).optional(),
    delivery_charge: Joi.number().min(0).max(100000).optional(),
    free_delivery_threshold_kg: Joi.number().min(0).max(1000).optional(),
  }).min(1),

  bulkUpdateOrderStatus: Joi.object({
    order_ids: Joi.array().items(Joi.string().uuid()).min(1).max(100).required(),
    status: Joi.string().valid(
      'pending', 'confirmed', 'preparing', 'ready_for_pickup',
      'out_for_delivery', 'delivered', 'cancelled'
    ).required(),
    ...statusChangeFields,
  }),
  
  updateOrderStatus: orderSchemas.updateStatus,
  assignRider: orderSchemas.assignRider,

  deleteCustomer: Joi.object({
    delete_orders: Joi.boolean().default(false),
    delete_addresses: Joi.boolean().default(false),
  }),
};
