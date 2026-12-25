// ============================================================================
// ADMIN PERMISSION ENFORCEMENT
// Loads the signed-in admin's effective permission codes and blocks requests
// that fall outside their assigned role.
//
// SECURITY MODEL — DEFAULT DENY:
//   • super_admin  → ['*']  (full access)
//   • role with no permissions or no admin_role_id → []  (no access)
//   • unmapped routes → DENY (unless explicitly allowlisted as "any admin")
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { query } from '../config/database';
import { ForbiddenError } from './errorHandler';
import { plainRoutePath } from '../utils/routePath';

declare global {
  namespace Express {
    interface Request {
      adminPermissions?: string[];
    }
  }
}

async function loadPermissions(userId: string, role: string): Promise<string[]> {
  if (role === 'super_admin') return ['*'];

  const result = await query(
    `SELECT u.admin_role_id,
            COALESCE(
              ARRAY_AGG(DISTINCT p.code) FILTER (WHERE p.code IS NOT NULL),
              ARRAY[]::text[]
            ) AS permissions
       FROM users u
       LEFT JOIN admin_role_permissions rp ON rp.role_id = u.admin_role_id
       LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE u.id = $1
      GROUP BY u.admin_role_id`,
    [userId]
  );

  const row = result.rows[0];
  // SECURITY FIX: role-less admin → no access (was: full access "god mode")
  if (!row) return [];
  return row.permissions || [];
}

/** An admin's current permission codes ("*" for the super admin) — used by the approval replay. */
export async function permissionsFor(userId: string, role: string): Promise<string[]> {
  return loadPermissions(userId, role);
}

export const attachAdminPermissions = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  if (!req.user?.id) return next();
  try {
    req.adminPermissions = await loadPermissions(req.user.id, req.user.role);
    next();
  } catch (err) {
    next(err);
  }
};

function hasAny(perms: string[], codes: string[]): boolean {
  if (perms.includes('*')) return true;
  return codes.some((c) => perms.includes(c));
}

// Sentinel: route is allowlisted for any authenticated admin (no perm required).
const ANY_ADMIN: string[] = ['__ANY_ADMIN__'];

/**
 * Map admin API method+path → required permission codes.
 * Returns ANY_ADMIN for routes any admin can access (e.g. /me, /profile).
 * Returns null for paths that are NOT mapped — default deny.
 */
function resolveRequiredPermissions(
  method: string,
  path: string,
  body?: Record<string, unknown>
): string[] | null {
  const m = method.toUpperCase();
  // Express also accepts "/orders/x/status/" and "/orders/x/STATUS": both used
  // to miss the exact checks below and fall through to a wider permission (A8).
  const p = plainRoutePath(path);

  // ── Any-admin routes (profile/session/token) ──────────────────────────
  if (p === '/me') return ANY_ADMIN;
  if (p === '/profile') return ANY_ADMIN;
  if (p.includes('verify-token') || p.includes('change-password')) return ANY_ADMIN;

  if (p === '/dashboard') {
    return ['orders.view', 'products.view', 'customers.view', 'settings.view', 'settings.update'];
  }
  // Sidebar badge counts — any authenticated admin may read their own counts.
  if (p === '/badge-counts') return ANY_ADMIN;
  // Any active admin may give a second-admin approval code (their own).
  if (p === '/approval-codes') return ANY_ADMIN;
  // Approval queue: everyone sees their own entries (GET); deciding needs
  // approvals.decide — checked again in the controller.
  if (p === '/approvals') return ANY_ADMIN;
  if (p.startsWith('/approvals/')) return ['approvals.decide'];
  if (p.startsWith('/orders')) {
    if (m === 'GET') return ['orders.view'];
    if (p === '/orders/bulk-status' || p.endsWith('/status')) {
      if (body?.status === 'cancelled') return ['orders.cancel'];
      if (body?.status === 'refunded') return ['orders.refund'];
      return ['orders.update'];
    }
    if (p.endsWith('/assign-rider')) return ['orders.assign_rider'];
    if (p.endsWith('/payment-received')) return ['orders.update'];
    if (p.includes('/items/') && p.endsWith('/weight')) return ['orders.update'];
    if (p.endsWith('/toggle-phone') || p.endsWith('/assign-ocp') || p.endsWith('/ocp-phone')) {
      return ['orders.update'];
    }
    if (m === 'DELETE') return ['orders.cancel'];
    return ['orders.update'];
  }
  if (p.startsWith('/products')) {
    // Editing prices needs the list it edits (G12).
    if (m === 'GET') return ['products.view', 'products.update'];
    // Gallery add/remove is an edit of an existing product, not create/delete.
    if (/^\/products\/[^/]+\/images(\/|$)/.test(p)) return ['products.update'];
    if (m === 'DELETE') return ['products.delete'];
    if (m === 'POST') return ['products.create'];
    return ['products.update'];
  }
  // Stock management. Normal stock intake belongs to Finance -> stock purchase;
  // every direct mutation here (emergency add, waste, quality convert, and the
  // OCP shift/return/transfer moves) is a stock adjustment and needs the
  // dedicated 'stock.adjust' code — 'products.update' alone is not enough.
  if (p.startsWith('/stock')) {
    if (
      p === '/stock/add' ||
      p === '/stock/waste' ||
      p === '/stock/convert' ||
      p === '/stock/shift' ||
      p === '/stock/return' ||
      p === '/stock/transfer' ||
      p === '/stock/count'
    ) {
      return ['stock.adjust'];
    }
    // A stock keeper (stock.adjust) must see the stock it adjusts (G12).
    return m === 'GET' ? ['products.view', 'products.update', 'stock.adjust'] : ['products.update'];
  }
  if (p.startsWith('/categories')) {
    // Category names are needed to filter / file products (G12).
    return m === 'GET'
      ? ['categories.manage', 'products.view', 'products.update', 'products.create']
      : ['categories.manage'];
  }
  if (p.startsWith('/customers')) {
    // PII export has its own granular code (view kept as fallback so existing
    // city admins keep working until roles are re-seeded).
    if (p === '/customers/export' && m === 'GET') return ['customers.export'];
    // Deleting/anonymizing a customer is stronger than editing one.
    if (m === 'DELETE') return ['customers.delete'];
    return m === 'GET' ? ['customers.view'] : ['customers.update'];
  }
  if (p.startsWith('/riders')) {
    if (p.includes('/cash-settlements') || p.includes('/cash-hand-ins')) {
      return m === 'GET' ? ['riders.view', 'finance.rider_cash.receive'] : ['finance.rider_cash.receive'];
    }
    return m === 'GET' ? ['riders.view', 'riders.manage'] : ['riders.manage'];
  }
  if (p.startsWith('/whatsapp-orders') || p.startsWith('/atta-requests')) {
    return m === 'GET' ? ['orders.view'] : ['orders.update'];
  }
  if (p.startsWith('/coupons')) {
    return m === 'GET' ? ['coupons.view', 'coupons.manage'] : ['coupons.manage'];
  }
  // Reviews & complaints moderation. New granular codes, with order codes as a
  // fallback so existing city admins (who already manage orders) keep access
  // without a permission reseed; super_admin passes via '*'.
  if (p.startsWith('/reviews')) {
    return m === 'GET'
      ? ['reviews.view', 'reviews.manage', 'orders.view']
      : ['reviews.manage', 'orders.update'];
  }
  if (p.startsWith('/complaints')) {
    // A complaint refund moves money — require the orders refund permission.
    if (m === 'POST' && p.endsWith('/refund')) return ['orders.refund'];
    return m === 'GET'
      ? ['complaints.view', 'complaints.manage', 'orders.view']
      : ['complaints.manage', 'orders.update'];
  }
  // User guidance tips. New codes with settings.* fallback so admins who manage
  // settings keep access without a permission reseed; super_admin via '*'.
  if (p.startsWith('/tips')) {
    return m === 'GET'
      ? ['tips.view', 'tips.manage', 'settings.view', 'settings.update']
      : ['tips.manage', 'settings.update'];
  }
  // Rider applications + work-as-rider page content. Riders codes as fallback.
  if (p.startsWith('/rider-applications') || p.startsWith('/work-as-rider')) {
    return m === 'GET'
      ? ['rider_applications.view', 'rider_applications.manage', 'riders.view', 'riders.manage']
      : ['rider_applications.manage', 'riders.manage'];
  }
  // Restaurant (B2B) accounts — review requests + manage approved restaurants.
  if (p.startsWith('/restaurants')) {
    // Its own address for the same act: the same permissions as any order.
    if (/^\/restaurants\/orders\/[^/]+\/status$/.test(p)) return [body?.status === 'cancelled' ? 'orders.cancel' : 'orders.update'];
    return m === 'GET'
      ? ['restaurants.view', 'restaurants.manage']
      : ['restaurants.manage'];
  }
  // Order Collection Points: stock-send + settlement-receive have their own
  // codes; everything else under /ocp is general OCP management.
  if (p.startsWith('/ocp')) {
    if (p.includes('/shortages')) return ['ocp.shortages.manage', 'ocp.manage'];
    if (p.includes('/stock')) return ['ocp.stock.send', 'ocp.manage'];
    if (p.includes('/settlements')) return ['ocp.settlements.receive', 'ocp.manage'];
    // Listing the points is a prerequisite for every sub-permission (you
    // cannot send stock to / settle with a point you cannot see).
    if (m === 'GET') {
      return ['ocp.manage', 'ocp.stock.send', 'ocp.settlements.receive', 'ocp.shortages.manage'];
    }
    return ['ocp.manage'];
  }
  if (p.startsWith('/addresses')) return m === 'GET' ? ['addresses.view'] : ['addresses.update'];
  if (p.startsWith('/cities')) {
    if (m === 'GET') return ANY_ADMIN; // city list needed by header switcher
    return ['settings.cities.manage', 'settings.update'];
  }
  if (p.startsWith('/delivery-zones')) {
    return m === 'GET'
      ? ['settings.delivery_zones.view', 'settings.delivery_zones.manage', 'settings.view', 'settings.update']
      : ['settings.delivery_zones.manage', 'settings.update'];
  }
  if (p === '/settings' && m === 'GET') {
    return ['settings.delivery.view', 'settings.delivery.update', 'settings.view', 'settings.update'];
  }
  if (p === '/settings/delivery') {
    return m === 'GET'
      ? ['settings.delivery.view', 'settings.delivery.update', 'settings.view', 'settings.update']
      : ['settings.delivery.update', 'settings.update'];
  }
  // Atta Chakki charges sit on the Delivery tab (read-only for city admins;
  // only the super admin may change them — checked in the controller).
  if (p === '/settings/atta-charges' && m === 'GET') {
    return ['settings.delivery.view', 'settings.delivery.update', 'settings.view', 'settings.update'];
  }
  if (p.startsWith('/settings/time-slots')) {
    // Restaurant-audience slots are managed from the Restaurants page by
    // restaurant admins who may hold no Settings permissions at all.
    const restaurantAudience = /[?&]audience=restaurant\b/.test(path);
    if (m === 'GET') {
      return [
        'settings.timeslots.view',
        'settings.timeslots.manage',
        'settings.view',
        'settings.update',
        'riders.view',
        'riders.manage',
        'orders.view',
        'orders.assign_rider',
        'restaurants.view',
        'restaurants.manage',
      ];
    }
    return restaurantAudience
      ? ['settings.timeslots.manage', 'settings.update', 'restaurants.manage']
      : ['settings.timeslots.manage', 'settings.update'];
  }
  if (p.startsWith('/settings/business-hours')) {
    return m === 'GET'
      ? ['settings.business_hours.view', 'settings.business_hours.update', 'settings.view', 'settings.update']
      : ['settings.business_hours.update', 'settings.update'];
  }
  if (p.startsWith('/site-settings/brand')) {
    return m === 'GET'
      ? ['settings.brand.view', 'settings.brand.update', 'settings.view', 'settings.update']
      : ['settings.brand.update', 'settings.update'];
  }
  if (p.startsWith('/site-settings/favicon')) {
    return m === 'GET'
      ? ['settings.favicon.view', 'settings.favicon.update', 'settings.view', 'settings.update']
      : ['settings.favicon.update', 'settings.update'];
  }
  if (p.startsWith('/site-settings/hero')) {
    // Hero image is part of the storefront an admin already manages — anyone
    // who can edit the banner (or has general settings access) can edit it.
    return m === 'GET'
      ? ['settings.hero.view', 'settings.hero.update', 'settings.banner.view', 'settings.banner.update', 'settings.view', 'settings.update']
      : ['settings.hero.update', 'settings.banner.update', 'settings.update'];
  }
  if (
    p.startsWith('/site-settings/banner') ||
    p.startsWith('/site-settings/whatsapp-order')
  ) {
    return m === 'GET'
      ? ['settings.banner.view', 'settings.banner.update', 'settings.view', 'settings.update']
      : ['settings.banner.update', 'settings.update'];
  }
  // The app's home-screen widget: shop-front text like the banner, and the
  // people who write the offers choose which one it shows. The panel offered
  // the tab on the banner codes while this route asked for settings.* only,
  // so a city admin got the tab and then a refusal.
  if (p === '/site-settings/app-widget') {
    return m === 'GET'
      ? ['content.view', 'content.manage', 'settings.banner.view', 'settings.banner.update', 'settings.view', 'settings.update']
      : ['content.manage', 'settings.banner.update', 'settings.update'];
  }
  // Info, blog posts and offers (migration 83).
  if (p === '/articles' || p.startsWith('/articles/')) {
    return m === 'GET' ? ['content.view', 'content.manage'] : ['content.manage'];
  }
  if (p.startsWith('/settings') || p.startsWith('/site-settings')) {
    return m === 'GET'
      ? ['settings.view', 'settings.update']
      : ['settings.update'];
  }
  if (p.startsWith('/reports')) return ['orders.view'];
  // Franchise inquiries + marketing tools (migrations 45/46). These routes
  // used to be unmapped → default deny 403'd every non-super admin with no
  // way to grant access. The codes are seeded from PERMISSION_CATALOGUE the
  // next time the roles UI loads, so the super admin can now assign them.
  if (p.startsWith('/franchise-inquiries')) {
    return m === 'GET' ? ['franchise.view', 'franchise.manage'] : ['franchise.manage'];
  }
  if (p.startsWith('/marketing')) {
    return m === 'GET' ? ['marketing.view', 'marketing.manage'] : ['marketing.manage'];
  }

  // Unmapped — default deny.
  return null;
}

/**
 * A status change that names a rider also assigns that rider (the office's
 * "out for delivery"), so it needs the assigning permission as well. Read
 * before validation: only `rider_id` counts, the status rules drop `riderId`.
 */
const assignsRiderToo = (path: string, body: unknown): boolean =>
  /^(\/restaurants)?\/orders\/(bulk-status|[^/]+\/status)$/.test(plainRoutePath(path)) && Boolean((body as { rider_id?: unknown } | undefined)?.rider_id);

export const enforceAdminPermissions = (
  req: Request,
  _res: Response,
  next: NextFunction
): void => {
  const perms = req.adminPermissions ?? [];
  if (perms.includes('*')) return next();

  const required = resolveRequiredPermissions(
    req.method,
    req.path,
    req.body as Record<string, unknown> | undefined
  );

  // Default deny for unmapped routes.
  if (required === null) {
    return next(
      new ForbiddenError('You do not have permission to perform this action')
    );
  }

  // Allowlisted for any authenticated admin.
  if (required === ANY_ADMIN) return next();

  if (hasAny(perms, required)) {
    if (assignsRiderToo(req.path, req.body) && !hasAny(perms, ['orders.assign_rider'])) {
      return next(new ForbiddenError('You do not have permission to give an order to a rider'));
    }
    return next();
  }

  next(new ForbiddenError('You do not have permission to perform this action'));
};
