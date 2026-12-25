// ============================================================================
// Every office write route, and what the audit log keeps from BEFORE it.
//
// Read from the real routers. A new route fails here until it is put in one of
// the two lists: give it a reader (middleware/auditBefore.ts), or write down
// why it has no old value.
// ============================================================================
import express from 'express';
import routes from '../../src/routes';
import { listExpressRoutes } from '../../src/config/openapiRoutes';
import { beforeReader, valuesBefore } from '../../src/middleware/auditBefore';
import { query } from '../../src/config/database';
import logger from '../../src/utils/logger';

const ID = '0ddd2483-44c8-4514-a0a7-fd1453d219b6';

/** What is kept → the routes. */
const KEPT: Record<string, string[]> = {
  'own name and e-mail': ['PUT /profile'],
  'status of each order': ['PUT /orders/bulk-status'],
  'orders row': [
    'PUT /orders/:id/status', 'PUT /orders/:id/toggle-phone', 'PUT /orders/:id/payment-received', 'PUT /orders/:id/assign-rider',
    'POST /orders/:id/goods-due', 'POST /orders/:id/return-to-store', 'PATCH /orders/:id/assign-ocp', 'PATCH /orders/:id/ocp-phone',
    'DELETE /orders/:id', 'PUT /restaurants/orders/:id/status',
  ],
  'order line': ['PUT /orders/:id/items/:itemId/weight'],
  'rider with name and phone': [
    'PUT /riders/:id', 'DELETE /riders/:id', 'PATCH /riders/:id/status', 'PATCH /riders/:id/verify',
    'POST /riders/:id/cash-settlements/receive', 'POST /riders/:id/cash-hand-ins/:handInId/reject',
  ],
  'rider rates': ['PUT /riders/:id/delivery-charges'],
  'products row': [
    'PUT /products/:id', 'PATCH /products/:id/toggle-active', 'POST /products/:id/images', 'DELETE /products/:id/images/:index',
    'DELETE /products/:id',
  ],
  'category of each product': ['PATCH /products/move-category'],
  'categories row': ['PUT /categories/:id', 'PATCH /categories/:id/toggle-active', 'DELETE /categories/:id'],
  'house number, area, had a pin / picture': [
    'PUT /addresses/:id/house-number', 'DELETE /addresses/:id/door-picture', 'DELETE /addresses/:id/location', 'DELETE /addresses/:id',
  ],
  'service_cities row': ['PUT /cities/:id/toggle', 'DELETE /cities/:id'],
  'out-of-area message': ['PUT /service-areas/messages'],
  'service_areas row': ['PUT /service-areas/:id', 'DELETE /service-areas/:id'],
  'inquiry status': ['PUT /franchise-inquiries/:id'],
  'marketing settings': ['PUT /marketing/settings'],
  'basket with its items': ['PUT /baskets/:id', 'DELETE /baskets/:id'],
  'delivery_zones row': ['PUT /delivery-zones/:id', 'PUT /delivery-zones/:id/toggle', 'DELETE /delivery-zones/:id'],
  'coupons row': ['PUT /coupons/:id', 'PATCH /coupons/:id/toggle', 'DELETE /coupons/:id'],
  'reviews row': ['PUT /reviews/:id'],
  'complaints row': ['PUT /complaints/:id', 'POST /complaints/:id/refund'],
  'application status and notes': ['PUT /rider-applications/:id'],
  'work-as-rider page': ['PUT /work-as-rider'],
  'restaurant delivery charges': ['PUT /restaurants/settings'],
  'restaurants row': [
    'POST /restaurants/:id/approve', 'POST /restaurants/:id/disable', 'POST /restaurants/:id/ban', 'PUT /restaurants/:id',
    'DELETE /restaurants/:id',
  ],
  shortage: ['POST /ocp/shortages/:id/resolve'],
  'OCP settlement': ['POST /ocp/settlements/:id/receive', 'POST /ocp/settlements/:id/reject'],
  'order_collection_points row': ['POST /ocp/:id/stock-requests', 'PUT /ocp/:id', 'DELETE /ocp/:id'],
  'approval_requests row': ['POST /approvals/:id/approve', 'POST /approvals/:id/reject'],
  'audit AI settings, never the key': ['PUT /corruption-audit/settings'],
  'user_tips row': ['PUT /tips/:id', 'DELETE /tips/:id'],
  'articles row': ['PUT /articles/:id', 'DELETE /articles/:id'],
  'atta_requests row': ['PUT /atta-requests/:id/status', 'PUT /atta-requests/:id/assign-rider'],
  logo: ['PUT /site-settings/brand', 'DELETE /site-settings/brand'],
  favicon: ['PUT /site-settings/favicon', 'DELETE /site-settings/favicon'],
  'hero picture': ['PUT /site-settings/hero', 'DELETE /site-settings/hero'],
  banner: ['PUT /site-settings/banner'],
  'app widget': ['PUT /site-settings/app-widget', 'DELETE /site-settings/app-widget'],
  'WhatsApp link': ['PUT /site-settings/whatsapp-order'],
  'WhatsApp links of all cities': ['PUT /site-settings/whatsapp-order/bulk'],
  'delivery charges': ['PUT /settings/delivery'],
  'atta charges': ['PUT /settings/atta-charges'],
  'time slot': ['PUT /settings/time-slots/:id', 'DELETE /settings/time-slots/:id'],
  'business hours': ['PUT /settings/business-hours'],
  'platform switches': ['PUT /settings/platform'],
  'chat settings, never the key': ['PUT /settings/ai-chat'],
  'role with its permissions': ['PUT /roles/:id', 'DELETE /roles/:id'],
  'staff account with its role': ['PUT /roles/assign/:id', 'PUT /roles/users/:id', 'DELETE /roles/users/:id'],
  'purchase_requests row': ['POST /purchase-requests/:id/approve', 'POST /purchase-requests/:id/reject'],
  'workers row': ['PUT /workers/:id', 'POST /workers/:id/increment', 'POST /workers/:id/pay'],
  'mark of that day': ['POST /workers/:id/attendance'],
  'profit formula': ['PUT /profit-settings'],
  'shareholders row': ['PUT /shareholders/:id', 'POST /shareholders/:id/pay'],
};

/** No old value, on purpose → why. */
const NOTHING_KEPT: Record<string, string[]> = {
  'secret: an old password is never kept': ['POST /change-password'],
  'privacy: deleting a customer must not leave a copy here': ['DELETE /customers/:id'],
  'before the sign-in, not logged here': ['POST /login'],
  'makes something new': [
    'POST /riders', 'POST /products', 'POST /categories', 'POST /whatsapp-orders', 'POST /cities', 'POST /cities/import-catalog',
    'POST /service-areas', 'POST /baskets', 'POST /delivery-zones', 'POST /coupons', 'POST /restaurants/orders', 'POST /ocp', 'POST /tips',
    'POST /articles', 'POST /articles/images', 'POST /settings/time-slots', 'POST /roles/', 'POST /roles/users', 'POST /expenses',
    'POST /stock-purchase', 'POST /rider-payment', 'POST /workers', 'POST /shareholders', 'POST /approval-codes', 'POST /corruption-audit/cash-handovers',
  ],
  'every move is its own line in the stock ledger': [
    'POST /stock/add', 'POST /stock/waste', 'POST /stock/convert', 'POST /stock/shift', 'POST /stock/return', 'POST /stock/transfer', 'POST /stock/count',
  ],
  'each request keeps what was asked, who decided and when': ['POST /approvals/approve-all', 'POST /purchase-requests/approve-all'],
  'changes nothing that was stored': ['POST /marketing/run-reminders', 'POST /reconciliation/run', 'POST /corruption-audit/run', 'POST /corruption-audit/settings/test'],
};

const byRoute = (lists: Record<string, string[]>) => Object.fromEntries(Object.entries(lists).flatMap(([what, all]) => all.map((r) => [r, what])));

describe('the old value of every office change', () => {
  const app = express();
  app.use('/api', routes);
  const real = listExpressRoutes(app)
    .filter((r) => r.method !== 'GET' && /^\/api\/(admin|finance)\//.test(r.path))
    .map((r) => ({ method: r.method, path: r.path.replace(/^\/api\/(admin|finance)/, '') }));

  it('is kept, or is on the list of those without one', () => {
    expect(real.length).toBeGreaterThan(130);
    const found = Object.fromEntries(real.map(({ method, path }) => {
      const kept = beforeReader(method, path.replace(/:\w+/g, ID).replace(/(.)\/$/, '$1'));
      return [`${method} ${path}`, kept?.keeps ?? null];
    }));
    const nothing = byRoute(NOTHING_KEPT);
    const expected = { ...byRoute(KEPT), ...Object.fromEntries(Object.keys(nothing).map((r) => [r, null])) };
    expect(found).toEqual(expected);
  });

  it('the only delete or update without one is a deleted customer', () => {
    const without = Object.keys(byRoute(NOTHING_KEPT)).filter((r) => !r.startsWith('POST '));
    expect(without).toEqual(['DELETE /customers/:id']);
  });

  it('an id that belongs to another table is not looked up in the first one', () => {
    expect(beforeReader('POST', `/ocp/shortages/${ID}/resolve`)?.keeps).toBe('shortage');
    expect(beforeReader('PUT', `/restaurants/orders/${ID}/status`)?.keeps).toBe('orders row');
    expect(beforeReader('PUT', `/ocp/something-new/${ID}`)).toBeNull();
  });
});

describe('reading the old value goes wrong', () => {
  const asked = { body: {}, cityId: null, userId: null };
  const seen = () => (query as jest.Mock).mock.calls.map((c) => String(c[0]));
  const settle = () => new Promise((r) => { setTimeout(r, 20); });

  it('the entry says so, the server log has it and the owner is told; nothing is thrown', async () => {
    (query as jest.Mock).mockImplementation(async (sql: string) => {
      if (sql.includes('FROM products')) throw new Error('connection lost');
      return { rows: sql.includes("role = 'super_admin'") ? [{ id: 'owner' }] : [] };
    });
    await expect(valuesBefore('PUT', `/products/${ID}`, asked)).resolves.toEqual({ old_value_not_read: true });
    await settle();
    expect(logger.error).toHaveBeenCalledWith('Could not read the old values for the audit log', expect.objectContaining({ error: 'connection lost' }));
    expect(seen().some((s) => s.includes('INSERT INTO notifications'))).toBe(true);
  });

  it('text that is no id at all is no alarm', async () => {
    (query as jest.Mock).mockRejectedValue(Object.assign(new Error('invalid input syntax for type uuid'), { code: '22P02' }));
    await expect(valuesBefore('PUT', '/products/123', asked)).resolves.toBeNull();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('a read that hangs does not hold the change back', async () => {
    jest.useFakeTimers();
    try {
      (query as jest.Mock).mockReturnValue(new Promise(() => undefined));
      const read = valuesBefore('PUT', `/products/${ID}`, asked);
      await jest.advanceTimersByTimeAsync(5001);
      await expect(read).resolves.toEqual({ old_value_not_read: true });
    } finally {
      jest.useRealTimers();
    }
  });
});
