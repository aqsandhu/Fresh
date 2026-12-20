// ============================================================================
// Website Types — Self-contained (no monorepo dependencies)
// ============================================================================

// ---------------------------------------------------------------------------
// Core domain types (defined locally for Vercel compatibility)
// ---------------------------------------------------------------------------

export type UserRole = 'customer' | 'admin' | 'super_admin' | 'rider' | 'moderator';
export type UserStatus = 'active' | 'inactive' | 'suspended' | 'pending';
export type OrderStatus = 'pending' | 'confirmed' | 'preparing' | 'ready_for_pickup' | 'out_for_delivery' | 'delivered' | 'cancelled' | 'refunded';

/** UI-facing order status used on orders list + track pages (mapped from backend OrderStatus). */
export type OrderDisplayStatus =
  | 'received'
  | 'preparing'
  | 'out-for-delivery'
  | 'delivered'
  | 'cancelled'
  | 'refunded';
export type PaymentStatus = 'pending' | 'completed' | 'failed' | 'refunded';
export type PaymentMethod = 'cod' | 'card' | 'easypaisa' | 'jazzcash' | 'online';
// The database enum (the enum contract test checks it) — 'ml' was missing here.
export type { UnitType } from '@freshbazar/shared-types';
import type { ApiAddressSnapshot, ApiOrderItemRow } from '@freshbazar/shared-types';
import type { UnitType } from '@freshbazar/shared-types';

export interface User {
  id: string;
  phone: string;
  full_name: string;
  email?: string;
  role: UserRole;
  status: UserStatus;
  avatar_url?: string;
  avatarUrl?: string;
  name?: string;
  last_login_at?: string;
  created_at?: string;
}

export interface Product {
  id: string;
  name: string;
  nameEn?: string;
  nameUr?: string;
  nameUrdu?: string;
  description?: string;
  descriptionEn?: string;
  price: number;
  sale_price?: number;
  unit: UnitType;
  unit_quantity?: number;
  unitType?: string;
  stock_quantity?: number;
  stockQuantity?: number;
  /** UI convenience alias populated by mapBackendProduct. */
  stock?: number;
  image_url?: string;
  image?: string;
  primaryImage?: string;
  images?: string[];
  category_id?: string;
  categoryId?: string;
  is_featured?: boolean;
  isFeatured?: boolean;
  is_active?: boolean;
  isActive?: boolean;
  compareAtPrice?: number;
  inStock?: boolean;
  /** UI badge: in stock and active. */
  isFresh?: boolean;
  rating?: number;
  reviews?: number;
  tags?: string[];
  chickenOnly?: boolean;
  isChickenOnly?: boolean;
  category?: string;
  /** The category's display name ("Dry Fruit"); `category` holds its slug. */
  categoryName?: string;
  /** Readable address segment — /product/<slug>. */
  slug?: string;
  /** Optional admin-set fraction prices; null/undefined => derive from `price`. */
  halfKgPrice?: number | null;
  quarterKgPrice?: number | null;
  halfDozenPrice?: number | null;
  /** Explicit Quality-B / Quality-C fraction prices (admin overrides). */
  halfKgPriceB?: number | null;
  quarterKgPriceB?: number | null;
  halfDozenPriceB?: number | null;
  halfKgPriceC?: number | null;
  quarterKgPriceC?: number | null;
  halfDozenPriceC?: number | null;
  /** Per-product availability of the half/quarter-kg units (default true). */
  allowHalfKg?: boolean;
  allowQuarterKg?: boolean;
  /** Quality tiers. A = `price` + `stock`/`stockQuantity`. B/C optional; each has
   *  its own consumer price and its own stock bucket (shared with restaurants). */
  priceB?: number | null;
  priceC?: number | null;
  stockQuantityB?: number;
  stockQuantityC?: number;
  /** Whether this product's category counts toward the free-delivery threshold. */
  qualifiesForFreeDelivery?: boolean;
  /** Weight may differ at packing — show the note popup when adding. */
  isVariableWeight?: boolean;
  variableWeightNote?: string | null;
}

/** Which unit fraction of the product the customer picked. */
export type ProductUnit = 'full' | 'half_kg' | 'quarter_kg' | 'half_dozen';

/** Quality tier the customer picked. A is always offered; B/C only when priced. */
export type ProductQuality = 'A' | 'B' | 'C';

export interface Category {
  id: string;
  name: string;
  nameEn?: string;
  nameUr?: string;
  nameUrdu?: string;
  description?: string;
  slug?: string;
  image_url?: string;
  imageUrl?: string;
  /** UI convenience alias populated by mapBackendCategory. */
  image?: string;
  is_active?: boolean;
  isActive?: boolean;
  icon?: string;
  displayOrder?: number;
  productCount?: number;
  subcategories?: Category[];
}

// Cart item used by the store (has full Product object).
// `unit` distinguishes e.g. "1 kg apples" from "half kg apples" so the same
// product can appear twice in the cart at different fraction prices.
export interface CartStoreItem {
  product: Product;
  quantity: number;
  unit?: ProductUnit;
  /** Quality tier (A/B/C). Defaults to 'A' for old lines / single-quality products. */
  quality?: ProductQuality;
  /** Price per `unit` (at the chosen quality) at add time. Mirrors the server. */
  unitPrice?: number;
}

// API-level cart item (flat structure with IDs)
export interface CartItem {
  id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  image_url?: string;
}

export interface Order {
  id: string;
  order_number: string;
  orderNumber?: string;
  user_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  paymentStatus?: string;
  payment_method: PaymentMethod;
  paymentMethod?: string;
  subtotal: number;
  delivery_charge: number;
  deliveryCharge?: number;
  discount_amount?: number;
  discountAmount?: number;
  coupon_discount?: number;
  coupon_code?: string | null;
  total_amount: number;
  totalAmount?: number;
  paid_amount?: number;
  paidAmount?: number;
  delivery_address_id?: string;
  addressId?: string;
  delivery_address_snapshot?: ApiAddressSnapshot | null;
  deliveryAddressSnapshot?: ApiAddressSnapshot | null;
  rider_id?: string;
  riderId?: string;
  rider_name?: string;
  riderName?: string;
  rider_phone?: string;
  riderPhone?: string;
  notes?: string;
  customer_notes?: string;
  customerNotes?: string;
  cancelled_reason?: string;
  scheduled_delivery_at?: string;
  slot_name?: string;
  slotName?: string;
  slot_start?: string;
  slot_end?: string;
  start_time?: string;
  startTime?: string;
  end_time?: string;
  endTime?: string;
  requested_delivery_date?: string;
  requestedDeliveryDate?: string;
  show_customer_phone?: boolean;
  showCustomerPhone?: boolean;
  customer_name?: string;
  customerName?: string;
  customer_phone?: string;
  customerPhone?: string;
  customer_email?: string;
  customerEmail?: string;
  address_latitude?: number;
  addressLatitude?: number;
  address_longitude?: number;
  addressLongitude?: number;
  address_door_picture_url?: string;
  addressDoorPictureUrl?: string;
  placed_at?: string;
  placedAt?: string;
  confirmed_at?: string;
  confirmedAt?: string;
  preparing_at?: string;
  preparingAt?: string;
  ready_at?: string;
  readyAt?: string;
  out_for_delivery_at?: string;
  outForDeliveryAt?: string;
  delivered_at?: string;
  deliveredAt?: string;
  cancelled_at?: string;
  cancelledAt?: string;
  created_at: string;
  items?: ApiOrderItemRow[];
}

export interface Address {
  id: string;
  user_id: string;
  label: string;
  house_number: string;
  street_address: string;
  area: string;
  city: string;
  landmark?: string;
  latitude?: number;
  longitude?: number;
  written_address?: string;
  writtenAddress?: string;
  address_type?: string;
  addressType?: string;
  is_default: boolean;
}

export interface AttaChakkiRequest {
  id: string;
  user_id?: string;
  request_number?: string;
  status: string;
  wheat_quantity_kg: number;
  wheat_quality?: string;
  flour_type: string;
  service_charge?: number | string;
  milling_charge?: number | string;
  delivery_charge?: number | string;
  total_amount: number | string;
  payment_status?: string;
  pickup_address?: string;
  special_instructions?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface ChatMessage {
  id: string;
  order_id: string;
  sender_type: string;
  sender_id: string;
  message: string;
  created_at: string;
}

export interface Banner {
  id: string;
  title: string;
  image_url: string;
  link?: string;
  is_active: boolean;
  sort_order: number;
}

export interface Rider {
  id: string;
  user_id: string;
  full_name?: string;
  fullName?: string;
  phone?: string;
  email?: string;
  cnic?: string;
  vehicle_type: string;
  vehicleType?: string;
  vehicle_number?: string;
  vehicleNumber?: string;
  driving_license_number?: string;
  drivingLicenseNumber?: string;
  emergency_contact_name?: string;
  emergencyContactName?: string;
  emergency_contact_phone?: string;
  emergencyContactPhone?: string;
  bank_account_title?: string;
  bankAccountTitle?: string;
  bank_account_number?: string;
  bankAccountNumber?: string;
  bank_name?: string;
  bankName?: string;
  avatar_url?: string;
  avatarUrl?: string;
  status: string;
  rating: number;
  total_deliveries: number;
  totalDeliveries?: number;
  verification_status?: string;
  verificationStatus?: string;
}

// ---------------------------------------------------------------------------
// Auth Types
// ---------------------------------------------------------------------------

export interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (phone: string, password: string) => Promise<void>;
  logout: () => void;
  setUser: (user: User | null) => void;
}

// ---------------------------------------------------------------------------
// API Response Types
// ---------------------------------------------------------------------------

export interface ApiResponse<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
  error?: unknown;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  products?: T[];
}

// ---------------------------------------------------------------------------
// Website-specific Types
// ---------------------------------------------------------------------------

export interface ProductFilters {
  minPrice?: number;
  maxPrice?: number;
  inStockOnly?: boolean;
  sortBy?: 'price-asc' | 'price-desc' | 'name-asc' | 'name-desc' | 'popular';
}

export interface CartState {
  items: CartStoreItem[];
  cartsByCity: Record<string, CartStoreItem[]>;
  activeCityId: string | null;
  deliveryBaseCharge: number;
  deliveryFreeThreshold: number;
  /**
   * null = the account holds this cart; 'guest' = made while signed out;
   * 'pending' = a change the server has not got yet (see lib/savedCart).
   */
  unsaved: 'guest' | 'pending' | null;
  /** The city whose cart the account holds, as far as this browser knows. */
  savedCityId: string | null;
  /** True after Zustand persist has loaded items from localStorage. */
  hasHydrated: boolean;
  setHasHydrated: (h: boolean) => void;
  /**
   * Add `quantity` of `product`. When `unit` is something other than 'full'
   * the line is keyed separately and uses the product's unit-specific price
   * (admin override or derived from `price`).
   */
  addItem: (product: Product, quantity?: number, unit?: ProductUnit, quality?: ProductQuality) => void;
  /** Remove by composite key (productId + unit + quality). */
  removeItem: (productId: string, unit?: ProductUnit, quality?: ProductQuality) => void;
  /** Update qty by composite key (productId + unit + quality). */
  updateQuantity: (productId: string, quantity: number, unit?: ProductUnit, quality?: ProductQuality) => void;
  clearCart: () => void;
  /** Swap to another city's saved cart (persists current cart first). */
  switchCity: (cityId: string) => void;
  loadDeliverySettings: () => Promise<void>;
  getTotalItems: () => number;
  getTotalPrice: () => number;
  getSubtotal: () => number;
  getDeliveryCharge: (isFreeDeliverySlot?: boolean) => number;
  getFinalTotal: (isFreeDeliverySlot?: boolean) => number;
  hasOnlyChicken: () => boolean;
}

export interface DashboardData {
  totalOrders: number;
  totalRevenue: number;
  totalCustomers: number;
  totalProducts: number;
  recentOrders: Order[];
  topProducts: Product[];
}

export interface DeliverySettings {
  freeThreshold: number;
  standardCharge: number;
}

export interface TimeSlot {
  id: string;
  date: string;
  start_time: string;
  end_time: string;
  max_orders: number;
  is_free_delivery_slot?: boolean;
}

export interface BusinessHours {
  day: string;
  open: string;
  close: string;
}

export interface Settings {
  business_name: string;
  contact_phone: string;
  delivery_settings: DeliverySettings;
}

export interface RiderStats {
  totalRiders: number;
  activeRiders: number;
  totalDeliveries: number;
  averageRating: number;
}
