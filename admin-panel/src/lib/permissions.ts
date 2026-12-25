import { normalizePermissions } from './adminUser';
import { ALL_SETTINGS_VIEW_CODES } from './settingsCodes';

/** Permission required to see each sidebar route (any listed code grants access). */
export const ROUTE_PERMISSIONS: Record<string, string[]> = {
  // Exactly the codes the server accepts for /admin/dashboard (G12): a role
  // with only, say, delivery-zone rights got a page full of refused calls.
  '/admin/dashboard': ['orders.view', 'products.view', 'customers.view', 'settings.view', 'settings.update'],
  '/admin/orders': ['orders.view'],
  // Catalog = Products + Categories tabs; Management = pricing/stock/finance tabs.
  '/admin/catalog': ['products.view', 'categories.manage'],
  '/admin/management': [
    'products.view',
    'products.update',
    'stock.adjust',
    'finance.expenses.view',
    'finance.expenses.create',
    'finance.stock_purchase.create',
    'finance.rider_payments.create',
    'finance.workers.manage',
    'finance.profit.view',
    'finance.profit.manage',
    'finance.shareholders.view',
    'finance.shareholders.manage',
    'finance.shareholders.pay',
  ],
  '/admin/products': ['products.view'],
  '/admin/price-manager': ['products.update'],
  '/admin/stock': ['products.update', 'products.view', 'stock.adjust'],
  // The page's first request is GET /finance/expenses, which the backend gates
  // on finance.expenses.view — admitting create-only roles just produced a 403
  // toast and an empty table.
  '/admin/expenses': ['finance.expenses.view'],
  '/admin/workers': ['finance.workers.manage'],
  // Same for GET /finance/profit (finance.profit.view).
  '/admin/profit': ['finance.profit.view'],
  '/admin/categories': ['categories.manage'],
  '/admin/customers': ['customers.view'],
  '/admin/riders': ['riders.view'],
  // Riders hub = Riders + Applications tabs.
  '/admin/riders-hub': ['riders.view', 'riders.manage', 'rider_applications.view', 'rider_applications.manage'],
  '/admin/atta-requests': ['orders.view'],
  // The page is an order-entry form: placing needs orders.update on the server.
  '/admin/whatsapp-orders': ['orders.update'],
  '/admin/addresses': ['addresses.view'],
  '/admin/service-cities': [
    'settings.cities.view',
    'settings.cities.manage',
    'settings.view',
    'settings.update',
  ],
  '/admin/delivery-zones': [
    'settings.delivery_zones.view',
    'settings.delivery_zones.manage',
    'settings.view',
    'settings.update',
  ],
  // Super admin only: the server's /admin/roles answers only the super admin,
  // so a city admin holding roles.manage got an empty page of 403s (G7).
  // '*' is held by the super admin alone.
  '/admin/roles': ['*'],
  '/admin/coupons-used': ['coupons.view', 'coupons.manage'],
  '/admin/reviews': ['reviews.view', 'reviews.manage', 'orders.view'],
  '/admin/complaints': ['complaints.view', 'complaints.manage', 'orders.view'],
  '/admin/user-tips': ['tips.view', 'tips.manage', 'settings.view', 'settings.update'],
  '/admin/articles': ['content.view', 'content.manage'],
  '/admin/rider-applications': ['rider_applications.view', 'rider_applications.manage', 'riders.view', 'riders.manage'],
  '/admin/restaurants': ['restaurants.view', 'restaurants.manage'],
  '/admin/ocp': ['ocp.manage', 'ocp.stock.send', 'ocp.settlements.receive', 'ocp.shortages.manage'],
  // Platform feature flags (API itself is super-admin only).
  '/admin/platform': ['settings.view', 'settings.update'],
  // Service areas (map polygons; API is super-admin only) — gate like the other
  // geography settings pages.
  '/admin/service-areas': [
    'settings.cities.view',
    'settings.cities.manage',
    'settings.delivery_zones.view',
    'settings.delivery_zones.manage',
    'settings.view',
    'settings.update',
  ],
  // Today's Basket combos (API is super-admin only) — product management codes.
  '/admin/baskets': ['products.view', 'products.update'],
  '/admin/franchise-inquiries': ['franchise.view', 'franchise.manage'],
  // Super admin only ('*'); no grantable code on purpose.
  '/admin/owner-checks': ['owner.checks'],
  '/admin/corruption-audit': ['owner.checks'],
  '/admin/abandoned-carts': ['marketing.view', 'marketing.manage'],
  '/admin/settings': ALL_SETTINGS_VIEW_CODES,
};

/** Routes tried in order when redirecting after login or on permission denial. */
export const ADMIN_ROUTE_FALLBACKS = [
  '/admin/dashboard',
  '/admin/orders',
  '/admin/products',
  '/admin/management',
  '/admin/stock',
  '/admin/expenses',
  '/admin/workers',
  '/admin/profit',
  '/admin/customers',
  '/admin/categories',
  '/admin/riders',
  '/admin/settings',
  '/admin/addresses',
  '/admin/atta-requests',
  '/admin/whatsapp-orders',
  '/admin/delivery-zones',
  '/admin/service-cities',
  '/admin/coupons-used',
  '/admin/reviews',
  '/admin/complaints',
  '/admin/user-tips',
  '/admin/articles',
  '/admin/rider-applications',
  '/admin/restaurants',
  '/admin/ocp',
];

export function hasPermission(
  permissions: string[] | undefined,
  required: string | string[]
): boolean {
  const perms = normalizePermissions(permissions);
  if (perms.length === 0) return false;
  if (perms.includes('*')) return true;
  const codes = Array.isArray(required) ? required : [required];
  return codes.some((c) => perms.includes(c));
}

/**
 * A ?redirect= target after login: only a path inside this admin panel.
 * "//evil.com", "/\evil.com" or "/<tab>/evil.com" are read by browsers as
 * another site, so backslashes / control characters are refused and the path
 * is re-parsed to be sure it stays on this origin.
 */
export function safeAdminRedirect(target: string | null | undefined): string | null {
  if (!target || !target.startsWith('/') || target.startsWith('//')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f\s]/.test(target)) return null;
  try {
    const base = 'https://same-site.invalid';
    const u = new URL(target, base);
    if (u.origin !== base) return null;
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

export function canAccessRoute(
  path: string,
  permissions: string[] | undefined
): boolean {
  if (path === '/admin/no-access') return true;
  const required = ROUTE_PERMISSIONS[path];
  if (!required) return true;
  return hasPermission(normalizePermissions(permissions), required);
}

export function firstAccessibleRoute(
  permissions: string[] | undefined
): string | null {
  const perms = normalizePermissions(permissions);
  if (perms.length === 0) return null;
  return ADMIN_ROUTE_FALLBACKS.find((p) => canAccessRoute(p, perms)) ?? null;
}
