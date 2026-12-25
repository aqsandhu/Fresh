// ============================================================================
// Duty ended by the rider's phone because live location is gone: the office
// sees the reason, and gets an alert when he still has orders in hand.
// ============================================================================

import { jest } from '@jest/globals';
import request from 'supertest';
import { query } from '@/config/database';
import * as socket from '@/config/socket';
import riderRoutes from '@/routes/rider.routes';
import { buildApp, signAccessToken } from './helpers';

const mockQuery = query as jest.MockedFunction<typeof query>;
const app = buildApp('/api/rider', riderRoutes);
const rows = (r: unknown[] = []): any => ({ rows: r, rowCount: r.length, command: '', oid: 0, fields: [] });
const token = signAccessToken({ userId: 'rider-user', role: 'rider' });

let inHand = 0;
let was = 'available';
let events: ReturnType<typeof jest.spyOn>;

beforeEach(() => {
  inHand = 2;
  was = 'busy';
  events = jest.spyOn(socket, 'emitRiderEventToAdmins').mockImplementation(() => undefined);
  mockQuery.mockImplementation((async (sql: string, params: unknown[]) => {
    if (sql.includes('rider_status')) return rows([{ id: 'rider-user', role: 'rider', status: 'active', rider_id: 'rider-1', verification_status: 'verified' }]);
    if (sql.startsWith('SELECT id FROM riders')) return rows([{ id: 'rider-1' }]);
    if (sql.includes('COUNT(*)::int AS n')) return rows([{ n: inHand, was }]);
    if (sql.startsWith('UPDATE riders SET status')) return rows([{ id: 'rider-1', status: params[0] }]);
    if (sql.includes('u.full_name AS rider_name')) return rows([{ rider_name: 'Bilal' }]);
    return rows([]);
  }) as never);
});

const status = (body: object) => request(app).put('/api/rider/status').set('Authorization', `Bearer ${token}`).send(body);
const sent = (event: string) => (events.mock.calls as unknown[][]).filter((c) => c[1] === event).map((c) => c[2]);

describe('PUT /rider/status with a reason', () => {
  it('orders in hand: the live event has the reason and the office is alerted by name', async () => {
    expect((await status({ status: 'offline', reason: 'location_off' })).status).toBe(200);
    expect(sent('rider:status')).toEqual([{ riderId: 'rider-1', status: 'offline', activeTasks: 2, reason: 'location_off' }]);
    expect(sent('rider:location_lost')).toEqual([
      expect.objectContaining({
        riderName: 'Bilal',
        activeTasks: 2,
        reason: 'location_off',
        message: 'Bilal is off duty with 2 order(s) in hand — location is switched off on the phone. Please call them.',
      }),
    ]);
  });

  it('nothing in hand: the reason only', async () => {
    inHand = 0;
    await status({ status: 'offline', reason: 'location_not_precise' });
    expect(sent('rider:status')[0]).toMatchObject({ reason: 'location_not_precise' });
    expect(sent('rider:location_lost')).toEqual([]);
  });

  it('sent again after a lost answer: no second alert', async () => {
    was = 'offline';
    expect((await status({ status: 'offline', reason: 'location_off' })).status).toBe(200);
    expect(sent('rider:location_lost')).toEqual([]);
  });

  it.each([
    ['going off duty himself', { status: 'offline' }],
    ['an unknown reason', { status: 'offline', reason: '<b>hello</b>' }],
    ['not a text', { status: 'offline', reason: { a: 1 } }],
    ['a reason without going off', { status: 'available', reason: 'location_off' }],
  ])('%s: accepted, no reason passed on, no alert', async (_n, body) => {
    expect((await status(body)).status).toBe(200);
    expect(sent('rider:status')[0]).toMatchObject({ reason: null });
    expect(sent('rider:location_lost')).toEqual([]);
  });
});
