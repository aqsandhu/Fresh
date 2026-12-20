// ============================================================================
// COMPLAINTS STAY IN THEIR CITY — security check S6 (8 Dec 2026)
// ----------------------------------------------------------------------------
// A complaint with no city went to EVERY city's admin, the customer's name,
// phone and message included. Now:
//   - a complaint gets a city whenever one can be told (order → app's city →
//     latest order → saved address);
//   - a city admin sees only complaints of their city, never a city-less one;
//   - the super admin (who routes the rare city-less one) still sees them.
// ============================================================================

import { jest } from '@jest/globals';

const CITY = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
let scope: any = { cityId: CITY, cityName: 'Gujrat', unrestricted: false, dbReady: true };

jest.mock('@/config/feedbackSchema', () => ({
  ensureFeedbackTables: async () => true,
  hasComplaintImagesColumn: async () => false,
}));
jest.mock('@/utils/cityScope', () => ({
  resolveCityScope: async () => scope,
  resolvePublicCityId: async () => null,
}));
jest.mock('@/config/socket', () => ({ emitToCityAdmins: jest.fn() }));

import { query } from '@/config/database';
import { fileComplaint, listComplaints, getComplaint, updateComplaint } from '@/controllers/complaint.controller';

const mockQuery = query as jest.MockedFunction<typeof query>;
const ok = (rows: unknown[] = []): any => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });

function run(handler: any, req: any): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { resolve({ status: this.statusCode, body }); return this; },
    };
    handler(req, res, (err: unknown) => (err ? reject(err) : resolve({ status: res.statusCode, body: null })));
  });
}

const ID = '33333333-3333-4333-8333-333333333333';

describe('a city admin never sees a complaint without a city', () => {
  beforeEach(() => {
    scope = { cityId: CITY, cityName: 'Gujrat', unrestricted: false, dbReady: true };
  });

  it('list: a city admin gets "city = mine" only (no "OR city IS NULL")', async () => {
    mockQuery.mockResolvedValue(ok([]));
    await run(listComplaints, { user: { id: 'a-1', role: 'admin' }, query: {}, headers: {} });
    const sql = String(mockQuery.mock.calls[0][0]);
    expect(sql).toMatch(/c\.city_id = \$1/);
    expect(sql).not.toMatch(/IS NULL/);
    expect(mockQuery.mock.calls[0][1]).toEqual([CITY]);
  });

  it('list: the super admin working on one city also gets the city-less ones to route', async () => {
    mockQuery.mockResolvedValue(ok([]));
    await run(listComplaints, { user: { id: 's-1', role: 'super_admin' }, query: {}, headers: {} });
    expect(String(mockQuery.mock.calls[0][0])).toMatch(/c\.city_id = \$1 OR c\.city_id IS NULL/);
  });

  it.each([
    ['get', getComplaint, {}],
    ['update', updateComplaint, { status: 'resolved' }],
  ])('%s by id: a city-less complaint → 403 for a city admin', async (_n, handler, body) => {
    mockQuery.mockResolvedValue(ok([{ id: ID, city_id: null, status: 'open', user_id: 'u-1' }]));
    const out = await run(handler, { user: { id: 'a-1', role: 'admin' }, params: { id: ID }, body, query: {}, headers: {} });
    expect(out.status).toBe(403);
  });

  it('get by id: another city\'s complaint → 403', async () => {
    mockQuery.mockResolvedValue(ok([{ id: ID, city_id: OTHER, status: 'open', user_id: 'u-1' }]));
    const out = await run(getComplaint, { user: { id: 'a-1', role: 'admin' }, params: { id: ID }, query: {}, headers: {} });
    expect(out.status).toBe(403);
  });
});

describe('a new complaint gets a city', () => {
  const filed = () => mockQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO complaints'));

  beforeEach(() => {
    mockQuery.mockImplementation((async (sql: unknown, params: unknown[] = []) => {
      const text = String(sql);
      if (text.includes('ticket_number = $1') || text.includes('FROM complaints WHERE ticket_number')) return ok([]);
      if (text.includes('SELECT id FROM service_cities WHERE id = $1')) return ok(params[0] === CITY ? [{ id: CITY }] : []);
      if (text.includes('AS city_id')) return ok([{ city_id: OTHER }]); // latest order / address city
      if (text.includes('INSERT INTO complaints')) return ok([{ id: ID, city_id: params[4], ticket_number: params[0], status: 'open' }]);
      return ok([]);
    }) as never);
  });

  it('without an order: the city the app sent (X-City-Id)', async () => {
    await run(fileComplaint, { user: { id: 'u-1', role: 'customer' }, body: { subject: 'Late delivery', message: 'It came two hours late.' }, headers: { 'x-city-id': CITY }, query: {} });
    expect(filed()?.[1]?.[4]).toBe(CITY);
  });

  it('without an order or a city from the app: the customer\'s latest order / address city', async () => {
    await run(fileComplaint, { user: { id: 'u-1', role: 'customer' }, body: { subject: 'Late delivery', message: 'It came two hours late.' }, headers: {}, query: {} });
    expect(filed()?.[1]?.[4]).toBe(OTHER);
  });

  it('a made-up city id from the app is not trusted', async () => {
    await run(fileComplaint, { user: { id: 'u-1', role: 'customer' }, body: { subject: 'Late delivery', message: 'It came two hours late.' }, headers: { 'x-city-id': '44444444-4444-4444-8444-444444444444' }, query: {} });
    expect(filed()?.[1]?.[4]).toBe(OTHER);
  });
});
