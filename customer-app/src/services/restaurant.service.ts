// Restaurant (B2B) service for the customer app — a session + API that are fully
// separate from the consumer auth (a restaurant-scoped Bearer token).

import type { ApiNumber, CheckoutReply, RestaurantCategory, RestaurantOrder, RestaurantSlot } from '@freshbazar/shared-types';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { API_BASE_URL } from '@utils/constants';

const TOKEN_KEY = 'restaurant_token';
const INFO_KEY = 'restaurant_info';

// Session secrets live in expo-secure-store (encrypted), not AsyncStorage.
// One-time migration moves any legacy AsyncStorage values across.
let migrationPromise: Promise<void> | null = null;
function migrateLegacyStorage(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      try {
        const [legacyToken, legacyInfo] = await Promise.all([
          AsyncStorage.getItem(TOKEN_KEY),
          AsyncStorage.getItem(INFO_KEY),
        ]);
        if (legacyToken != null) {
          await SecureStore.setItemAsync(TOKEN_KEY, legacyToken);
        }
        if (legacyInfo != null) {
          await SecureStore.setItemAsync(INFO_KEY, legacyInfo);
        }
        if (legacyToken != null || legacyInfo != null) {
          await AsyncStorage.multiRemove([TOKEN_KEY, INFO_KEY]);
        }
      } catch {
        /* non-fatal — session simply re-authenticates */
      }
    })();
  }
  return migrationPromise;
}

export interface RestaurantInfo {
  id: string;
  business_name: string;
  owner_name?: string | null;
  phone: string;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  status?: string;
  front_image_url?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface RestaurantCheckoutExtras {
  customer_notes?: string;
  time_slot_id?: string | null;
  requested_delivery_date?: string;
  urgent_delivery?: boolean;
  address?: string;
  latitude?: number;
  longitude?: number;
  front_image_url?: string | null;
  /** One checkout = one order (packages/shared-types placeOrderOnce). */
  checkout_id?: string;
  content_tag?: string;
}

export async function setRestaurantSession(token: string, info: RestaurantInfo): Promise<void> {
  await migrateLegacyStorage();
  await SecureStore.setItemAsync(TOKEN_KEY, token);
  await SecureStore.setItemAsync(INFO_KEY, JSON.stringify(info));
}
export async function getRestaurantToken(): Promise<string | null> {
  await migrateLegacyStorage();
  return SecureStore.getItemAsync(TOKEN_KEY);
}
export async function getRestaurantInfo(): Promise<RestaurantInfo | null> {
  await migrateLegacyStorage();
  const raw = await SecureStore.getItemAsync(INFO_KEY);
  try {
    return raw ? (JSON.parse(raw) as RestaurantInfo) : null;
  } catch {
    return null;
  }
}
export async function clearRestaurantSession(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
  await SecureStore.deleteItemAsync(INFO_KEY).catch(() => {});
}

async function rfetch<T = unknown>(path: string, options: RequestInit = {}, timeoutMs?: number): Promise<T> {
  const token = await getRestaurantToken();
  const controller = timeoutMs ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    ...(controller ? { signal: controller.signal } : {}),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  }).finally(() => clearTimeout(timer));
  let body: { message?: string; data?: unknown } = {};
  try {
    body = await res.json();
  } catch {
    /* empty */
  }
  if (!res.ok) {
    const err = Object.assign(new Error(body?.message || 'Request failed'), { status: res.status });
    if (res.status === 401) await clearRestaurantSession();
    throw err;
  }
  return (body?.data ?? body) as T;
}

/** A product of the restaurant storefront (the fields the screens and the pricing read). */
export interface RestaurantProduct {
  id: string;
  name_en: string;
  name_ur?: string | null;
  primary_image?: string | null;
  category_id?: string | null;
  unit_type?: string | null;
  price?: ApiNumber;
  price_b?: ApiNumber;
  price_c?: ApiNumber;
  restaurant_price_a?: ApiNumber;
  restaurant_price_b?: ApiNumber;
  restaurant_price_c?: ApiNumber;
  stock_quantity?: ApiNumber;
  stock_quantity_b?: ApiNumber;
  stock_quantity_c?: ApiNumber;
  allow_half_kg?: boolean | null;
  allow_quarter_kg?: boolean | null;
  /** Fraction prices are read by name: restaurant_half_kg_price_a … */
  [column: string]: unknown;
}

// Category / slot / order shapes are shared with the website (packages/shared-types — F4).
export type { RestaurantCategory, RestaurantOrder, RestaurantOrderLine, RestaurantSlot } from '@freshbazar/shared-types';

export interface RestaurantOrderItemInput {
  product_id: string;
  quantity: number;
  unit: string;
  quality: string;
}

/** The order, plus what tells a repeat from a new one. */
export type PlacedRestaurantOrder = RestaurantOrder & Pick<CheckoutReply, 'already_placed' | 'content_tag'>;

export const restaurantApi = {
  register: (input: {
    business_name: string;
    owner_name?: string;
    phone: string;
    pin: string;
    email?: string;
    address?: string;
    city?: string;
    city_id?: string;
  }) => rfetch('/restaurant/register', { method: 'POST', body: JSON.stringify(input) }),

  login: (phone: string, pin: string): Promise<{ token: string; restaurant: RestaurantInfo }> =>
    rfetch('/restaurant/login', { method: 'POST', body: JSON.stringify({ phone, pin }) }),

  deleteAccountByPin: (phone: string, pin: string): Promise<void> =>
    rfetch('/restaurant/delete-account-by-pin', {
      method: 'POST',
      body: JSON.stringify({ phone, pin }),
    }),

  getMe: (): Promise<RestaurantInfo> => rfetch('/restaurant/me'),
  /** The server asks for the PIN again before it deletes (a session alone is not enough). */
  deleteAccount: (pin: string): Promise<void> =>
    rfetch('/restaurant/delete-account', { method: 'POST', body: JSON.stringify({ pin }) }),
  getCategories: (): Promise<RestaurantCategory[]> => rfetch('/restaurant/categories'),
  getProducts: (categoryId?: string): Promise<RestaurantProduct[]> =>
    rfetch(`/restaurant/products${categoryId ? `?category=${encodeURIComponent(categoryId)}` : ''}`),
  getDelivery: (): Promise<{ base_charge: number; free_delivery_threshold: number; urgent_charge: number; urgent_eta: string; slot_cutoff_percent: number }> =>
    rfetch('/restaurant/delivery'),
  getTimeSlots: (date?: string): Promise<RestaurantSlot[]> =>
    rfetch(`/restaurant/time-slots${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  uploadFrontImage: async (uri: string): Promise<{ front_image_url: string }> => {
    const token = await getRestaurantToken();
    const fd = new FormData();
    const name = uri.split('/').pop() || 'front.jpg';
    const ext = (name.split('.').pop() || 'jpg').toLowerCase();
    // RN FormData file shape.
    fd.append('image', { uri, name, type: `image/${ext === 'jpg' ? 'jpeg' : ext}` } as any);
    const res = await fetch(`${API_BASE_URL}/restaurant/profile/front-image`, {
      method: 'POST',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: fd,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.message || 'Upload failed');
    return body?.data ?? body;
  },
  placeOrder: (items: RestaurantOrderItemInput[], extras: RestaurantCheckoutExtras = {}): Promise<PlacedRestaurantOrder> =>
    rfetch('/restaurant/orders', {
      method: 'POST',
      body: JSON.stringify({ items, ...extras }),
    }, 30000),
  /** What became of this checkout? null = no order. */
  getCheckoutOrder: async (checkoutId: string): Promise<CheckoutReply | null> => {
    const reply = await rfetch<CheckoutReply | null>(`/restaurant/orders/checkout/${checkoutId}`, {}, 8000);
    return reply?.order ? reply : null;
  },
  getOrders: (): Promise<RestaurantOrder[]> => rfetch('/restaurant/orders'),
};

// ── Client pricing (mirrors backend resolveQualityUnitPrice) ────────────────
export type Quality = 'A' | 'B' | 'C';
export type Unit = 'full' | 'half_kg' | 'quarter_kg' | 'half_dozen';

const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

export function qualityBasePrice(p: RestaurantProduct, q: Quality): number | null {
  // Restaurant pays restaurant_price_* (falling back to the consumer price for
  // that tier). A tier is offered only when its consumer price exists.
  if (q === 'B') {
    if (n(p?.price_b) == null) return null;
    return n(p?.restaurant_price_b) ?? n(p?.price_b);
  }
  if (q === 'C') {
    if (n(p?.price_c) == null) return null;
    return n(p?.restaurant_price_c) ?? n(p?.price_c);
  }
  return n(p?.restaurant_price_a) ?? n(p?.price) ?? 0;
}
export function availableQualities(p: RestaurantProduct): Quality[] {
  const out: Quality[] = ['A'];
  if (qualityBasePrice(p, 'B') != null) out.push('B');
  if (qualityBasePrice(p, 'C') != null) out.push('C');
  return out;
}
/** Shared stock for a quality tier (consumer + restaurant draw from the same bucket). */
export function qualityStock(p: RestaurantProduct, q: Quality): number {
  if (q === 'B') return Number(p?.stock_quantity_b ?? 0) || 0;
  if (q === 'C') return Number(p?.stock_quantity_c ?? 0) || 0;
  return Number(p?.stock_quantity ?? 0) || 0;
}
export function availableUnits(p: RestaurantProduct): { value: Unit; label: string; short: string }[] {
  const t = String(p?.unit_type || 'kg').toLowerCase();
  const baseShort = t === 'dozen' ? 'dozen' : t === 'kg' || t === 'gram' ? 'kg' : t || 'unit';
  const out: { value: Unit; label: string; short: string }[] = [{ value: 'full', label: `Per ${baseShort}`, short: baseShort }];
  if (t === 'kg' || t === 'gram') {
    if (p?.allow_half_kg !== false) out.push({ value: 'half_kg', label: 'Half kg', short: '½ kg' });
    if (p?.allow_quarter_kg !== false) out.push({ value: 'quarter_kg', label: 'Quarter kg', short: '¼ kg' });
  } else if (t === 'dozen') {
    out.push({ value: 'half_dozen', label: 'Half dozen', short: '½ dozen' });
  }
  return out;
}
/** Admin-set restaurant price for a fraction unit (restaurant_half_kg_price_a …), if any. */
export function explicitFractionPrice(p: RestaurantProduct, q: Quality, u: Unit): number | null {
  if (u === 'full') return null;
  const v = n(p?.[`restaurant_${u}_price_${q.toLowerCase()}`]);
  return v != null && v >= 0 ? v : null;
}

/**
 * Same precedence as the backend (resolveRestaurantUnitPrice) and the website:
 * the admin's explicit fraction price first, derived fraction otherwise. The
 * app used to always derive — a restaurant saw one half-kg price in the cart
 * and was billed another whenever the admin had set an override.
 */
export function unitPrice(p: RestaurantProduct, q: Quality, u: Unit): number | null {
  const base = qualityBasePrice(p, q);
  if (base == null) return null;
  const explicit = explicitFractionPrice(p, q, u);
  if (explicit != null) return explicit;
  if (u === 'half_kg') return base * 0.5;
  if (u === 'quarter_kg') return base * 0.25;
  if (u === 'half_dozen') return base * 0.5;
  return base;
}
export const round2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;

/** A delivery figure from the server, 0 included (0 = free delivery) — I22. */
export const deliveryFigure = (value: unknown, fallback: number): number => {
  const n = parseFloat(String(value ?? ''));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
export const money = (x: number) => `Rs. ${round2(x).toLocaleString('en-PK')}`;
