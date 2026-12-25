// ============================================================================
// THE RIDER'S PHONE SENDS AGAIN — pickup / deliver / problem report repeated
// after a lost answer, and a refused entry reported to the office.
// The database is mocked here: these pin WHICH answer is given and that a
// repeat writes nothing. tests/e2e/riderSync.e2e.ts checks the real books.
// ============================================================================

import { jest } from '@jest/globals';
import request from 'supertest';
import { query, withTransaction } from '@/config/database';
import * as socket from '@/config/socket';
import riderRoutes from '@/routes/rider.routes';
import { buildApp, signAccessToken } from './helpers';

const mockQuery = query as jest.MockedFunction<typeof query>;
const mockTransaction = withTransaction as unknown as jest.Mock<any>;
const app = buildApp('/api/rider', riderRoutes);
const rows = (r: unknown[] = []): any => ({ rows: r, rowCount: r.length, command: '', oid: 0, fields: [] });
const token = signAccessToken({ userId: 'rider-user', role: 'rider' });
const TASK = '11111111-1111-4111-8111-111111111111';

let written: string[] = [];
let task: Record<string, unknown> = {};
let deliveredBy: string | null = null;
let alreadyReported = false;

beforeEach(() => {
  written = [];
  task = { id: TASK, status: 'completed', order_id: 'order-1', atta_request_id: null, updated_by: null, task_type: 'delivery' };
  deliveredBy = null;
  alreadyReported = false;
  const answer = async (sql: string): Promise<any> => {
    if (/^\s*(UPDATE|INSERT)/.test(sql)) written.push(sql.replace(/\s+/g, ' ').trim());
    if (sql.includes('rider_status')) return rows([{ id: 'rider-user', role: 'rider', status: 'active', rider_id: 'rider-1', verification_status: 'verified' }]);
    if (sql.startsWith('SELECT id FROM riders')) return rows([{ id: 'rider-1' }]);
    if (sql.startsWith('SELECT * FROM rider_tasks')) return rows([task]);
    if (sql.startsWith('SELECT delivered_by')) return rows([{ delivered_by: deliveredBy }]);
    if (sql.includes('COALESCE(o.order_number, ar.request_number)')) return rows([{ rider_name: 'Bilal', task_id: TASK, order_id: 'order-1', reference: 'FB-1' }]);
    if (sql.includes('COUNT(*)::int AS n FROM audit_logs')) return rows([{ n: 0 }]);
    if (sql.includes("resource = 'rider_sync_issue' AND")) return rows(alreadyReported ? [{ x: 1 }] : []);
    return rows([]);
  };
  mockQuery.mockImplementation(((sql: string) => answer(sql)) as never);
  mockTransaction.mockImplementation((cb: (c: unknown) => unknown) => cb({ query: (sql: string) => answer(sql) }));
});

const send = (method: 'put' | 'post', url: string, body: object = {}) =>
  request(app)[method](`/api/rider${url}`).set('Authorization', `Bearer ${token}`).send(body);

describe('sent again after it was recorded', () => {
  it.each([
    ['his own delivery (stamped on the task)', { updated_by: 'rider-user' }, null],
    ['his own delivery from before the stamp (delivered_by on the order)', {}, 'rider-1'],
    ['his own atta drop-off', { updated_by: 'rider-user', order_id: null, atta_request_id: 'ar-1', task_type: 'atta_pickup' }, null],
  ])('%s → 200 alreadyDone, nothing written, nobody notified', async (_n, over, by) => {
    Object.assign(task, over);
    deliveredBy = by;
    const events = jest.spyOn(socket, 'emitRiderEventToAdmins').mockImplementation(() => undefined);
    const deliver = await send('put', `/tasks/${TASK}/deliver`, { notes: 'x' });
    expect(deliver.status).toBe(200);
    expect(deliver.body.data).toEqual({ alreadyDone: true });
    const pickup = await send('put', `/tasks/${TASK}/pickup`);
    expect([pickup.status, pickup.body.data]).toEqual([200, { alreadyDone: true }]);
    expect(written).toEqual([]);
    expect(events).not.toHaveBeenCalled();
  });

  it('his problem report → 200 alreadyDone, no second alert', async () => {
    task.status = 'failed';
    const events = jest.spyOn(socket, 'emitRiderEventToAdmins').mockImplementation(() => undefined);
    const res = await send('post', `/tasks/${TASK}/cancel`, { reason: 'Customer not home' });
    expect(res.status).toBe(200);
    expect(res.body.data.alreadyDone).toBe(true);
    expect(written).toEqual([]);
    expect(events).not.toHaveBeenCalled();
  });
});

describe('a real refusal stays a refusal', () => {
  it.each([
    ['closed by the office', { status: 'completed' }, 'Task is already completed — the office closed it'],
    ['finished by someone else', { status: 'completed', updated_by: 'someone' }, 'Task is already completed — the office closed it'],
    ['atta closed by the office', { status: 'completed', order_id: null, atta_request_id: 'ar-1' }, 'Task is already completed — the office closed it'],
    ['cancelled or reassigned', { status: 'cancelled' }, 'Task is already cancelled'],
    ['reported as a problem before', { status: 'failed' }, 'Task is already failed'],
  ])('%s → 409 with the reason', async (_n, over, message) => {
    Object.assign(task, over);
    const res = await send('put', `/tasks/${TASK}/deliver`);
    expect([res.status, res.body.message]).toEqual([409, message]);
    expect(written).toEqual([]);
  });
});

describe('POST /sync-issues', () => {
  const issue = { entry_id: 'e1', action: 'deliver', task_id: TASK, reference: 'FB-1', reason: 'Task is already cancelled.', cash_amount: 900, saved_at: '2026-12-25T09:05:00.000Z' };

  it('records it, adds it to the task notes and alerts the office — once', async () => {
    const events = jest.spyOn(socket, 'emitRiderEventToAdmins').mockImplementation(() => undefined);
    const res = await send('post', '/sync-issues', issue);
    expect(res.status).toBe(201);
    expect(written.map((w) => w.split(' ').slice(0, 3).join(' '))).toEqual(['INSERT INTO audit_logs', 'UPDATE rider_tasks SET']);
    expect(events).toHaveBeenCalledWith('rider-1', 'rider:sync_issue', expect.objectContaining({
      orderNumber: 'FB-1', cashAmount: 900,
      message: 'Bilal: delivery of #FB-1 was not recorded — Task is already cancelled. Cash the rider says he collected: Rs 900.',
    }));

    alreadyReported = true;
    written = [];
    const again = await send('post', '/sync-issues', issue);
    expect([again.status, again.body.data]).toEqual([200, { alreadyDone: true }]);
    expect(written).toEqual([]);
    expect(events).toHaveBeenCalledTimes(1);
  });

  it('refuses a report without the needed fields', async () => {
    expect((await send('post', '/sync-issues', { ...issue, action: 'other' })).status).toBe(422);
    expect((await send('post', '/sync-issues', { ...issue, reason: '' })).status).toBe(422);
  });
});
