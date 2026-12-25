// The queue that keeps a rider's work on the phone until the server has it.
// Each "phone" below is a queue of its own on the same storage, so a new one
// is what a restart of the app is.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { OfflineQueue, type QueueHandlers } from '../src/utils/offlineQueue';
import type { QueuedAction, TaskActionPayload } from '../src/types';

const noSignal = () => Object.assign(new Error('Network Error'), { isAxiosError: true });
const answered = (status: number, message = 'Task is already cancelled', data: unknown = { success: false, message }) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, data } });

let rider: string | null = 'r1';
const send = jest.fn<Promise<unknown>, [QueuedAction]>();
const report = jest.fn<Promise<unknown>, [QueuedAction, string]>();
const discard = jest.fn<void, [QueuedAction]>();
const phone = (over: Partial<QueueHandlers> = {}) => {
  const q = new OfflineQueue();
  q.configure({ owner: () => rider, send, report, discard, ...over });
  return q;
};
const deliver = (taskId = 't1', over: Partial<TaskActionPayload> = {}): TaskActionPayload => ({ action: 'deliver', taskId, reference: 'FB-1', cashAmount: 3000, ...over });
const pickup = (taskId = 't1'): TaskActionPayload => ({ action: 'pickup', taskId, reference: 'FB-1' });
const waiting = async (q: OfflineQueue) => (await q.getQueue()).map((e) => `${e.payload.action ?? e.type}:${e.payload.taskId ?? ''}`);
const sent = () => send.mock.calls.map(([e]) => `${e.payload.action ?? e.type}:${e.payload.taskId ?? ''}`);
const attention = (q: OfflineQueue) => q.getSnapshot().filter((e) => e.state === 'attention');

beforeEach(async () => {
  await AsyncStorage.clear();
  // one by one: resetAllMocks would also empty the AsyncStorage mock
  [send, report, discard].forEach((m) => m.mockReset());
  send.mockResolvedValue(undefined);
  report.mockResolvedValue(undefined);
  rider = 'r1';
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('saved before it is sent', () => {
  it('the entry is in storage while the request is still on its way', async () => {
    let stored: string[] = [];
    send.mockImplementation(async () => {
      stored = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith('@rider_unsent:'));
    });
    const q = phone();
    expect(await q.submit(deliver())).toEqual({ kind: 'sent', result: undefined });
    expect(stored).toHaveLength(1);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(discard).toHaveBeenCalledTimes(0); // no photo entry, delivery keeps its (absent) photo
  });

  it('a phone that cannot store it says so — and still tries to send', async () => {
    const { setItem } = AsyncStorage;
    AsyncStorage.setItem = async () => { throw new Error('disk full'); };
    try {
      send.mockRejectedValueOnce(noSignal());
      const q = phone();
      expect(await q.submit(deliver())).toMatchObject({ kind: 'kept', saved: false });
      await q.processQueue(true);
      expect(await q.getQueueSize()).toBe(0);
    } finally {
      AsyncStorage.setItem = setItem;
    }
  });

  it('tells the screens the number that waits, in a list that only changes when something does', async () => {
    send.mockRejectedValue(noSignal());
    const q = phone();
    const sizes: number[] = [];
    const stop = q.subscribe((n) => sizes.push(n));
    q.subscribe(() => { throw new Error('a broken screen'); });
    await q.submit(deliver('t1'));
    await q.submit(deliver('t2'));
    expect(sizes[sizes.length - 1]).toBe(2);
    expect(q.getSnapshot()).toBe(q.getSnapshot());
    stop();
  });
});

describe('never dropped for a bad connection', () => {
  it.each([
    ['no signal / timeout', noSignal()],
    ['sign-in expired and the refresh failed (401)', answered(401, 'Token expired')],
    ['session ended (403)', answered(403, 'Rider account is not active')],
    ['timeout answer (408)', answered(408)],
    ['too early (425)', answered(425)],
    ['too many requests (429)', answered(429, 'Too many requests, please try again later')],
    ['server fault (500)', answered(500, 'Internal server error')],
    ['server restarting (503)', answered(503)],
    ['a 404 page of the hosting, not of our server', answered(404, '', '<html>Not Found</html>')],
    ['a server version without this address', answered(404, 'Route /api/rider/x not found')],
    ['an unexpected error in the app', new TypeError('x is undefined')],
  ])('%s', async (_name, error) => {
    send.mockRejectedValue(error);
    const q = phone();
    expect(await q.submit(deliver())).toMatchObject({ kind: 'kept', saved: true });
    for (let i = 0; i < 12; i++) await q.processQueue(true);
    expect(await waiting(q)).toEqual(['deliver:t1']);
    expect(send).toHaveBeenCalledTimes(13);
    expect(attention(q)).toEqual([]);
  });

  it('nor for being old', async () => {
    send.mockRejectedValueOnce(noSignal());
    const q = phone();
    await q.submit(deliver());
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 40 * 24 * 3600 * 1000);
    await q.processQueue();
    expect(sent()).toEqual(['deliver:t1', 'deliver:t1']);
    expect(await q.getQueueSize()).toBe(0);
  });

  it('waits a little longer after each failure (up to 2 minutes); "Send now" does not wait', async () => {
    send.mockRejectedValue(noSignal());
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    const q = phone();
    await q.submit(deliver());
    await q.processQueue();
    expect(send).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 16_000);
    await q.processQueue();
    expect(send).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 10; i++) await q.processQueue(true);
    expect(send).toHaveBeenCalledTimes(12);
    clock.mockReturnValue(now + 16_000 + 121_000);
    await q.processQueue();
    expect(send).toHaveBeenCalledTimes(13);
  });
});

describe('restart, sign-out, another rider', () => {
  it('survives a restart of the app and is then sent', async () => {
    send.mockRejectedValueOnce(noSignal());
    await phone().submit(deliver('t1', { notes: 'guard' }));
    const restarted = phone();
    expect(await restarted.hasWork()).toBe(true);
    await restarted.processQueue(true);
    expect(send.mock.calls[1][0].payload).toMatchObject({ action: 'deliver', taskId: 't1', notes: 'guard', cashAmount: 3000 });
    expect(await restarted.hasWork()).toBe(false);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('stays through sign-out; another rider neither sees nor sends it; it goes when its rider is back', async () => {
    send.mockRejectedValueOnce(noSignal());
    const q = phone();
    await q.submit(deliver('t1'));
    rider = null; // signed out
    await q.processQueue(true);
    expect(q.getSnapshot()).toEqual([]);
    expect(await q.hasWork()).toBe(false);
    rider = 'r2';
    const second = phone();
    await second.submit(deliver('t2'));
    await second.processQueue(true);
    expect(second.getSnapshot()).toEqual([]);
    expect(sent()).toEqual(['deliver:t1', 'deliver:t2']);
    rider = 'r1';
    const back = phone();
    await back.processQueue(true);
    expect(sent()).toEqual(['deliver:t1', 'deliver:t2', 'deliver:t1']);
    expect(await back.getQueueSize()).toBe(0);
  });

  it('an answer that arrives after someone else signed in is not taken as a refusal', async () => {
    send.mockImplementationOnce(async () => {
      rider = 'r2';
      throw answered(404, 'Task not found');
    });
    const q = phone();
    await q.submit(deliver());
    rider = 'r1';
    expect(await waiting(q)).toEqual(['deliver:t1']);
    expect(attention(q)).toEqual([]);
  });
});

describe('storage of older versions and damage', () => {
  it('moves the old one-list queue over, whatever its age and number of tries, and sends it', async () => {
    const old = Date.now() - 5 * 24 * 3600 * 1000;
    await AsyncStorage.setItem('@offline_queue', JSON.stringify([
      { id: 'a', type: 'task_action', payload: { action: 'pickup', taskId: 't1' }, timestamp: old, retryCount: 2 },
      { id: 'b', type: 'task_action', payload: { action: 'deliver', taskId: 't1' }, timestamp: old, retryCount: 0 },
      null,
    ]));
    const q = phone();
    await q.processQueue();
    expect(sent()).toEqual(['pickup:t1', 'deliver:t1']);
    expect(send.mock.calls[0][0].riderId).toBe('r1');
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('old entries found while nobody is signed in go to the next rider who signs in', async () => {
    await AsyncStorage.setItem('@offline_queue', JSON.stringify([{ id: 'a', type: 'task_action', payload: { action: 'deliver', taskId: 't1' }, timestamp: 1, retryCount: 0 }]));
    rider = null;
    const q = phone();
    await q.load();
    rider = 'r1';
    await q.processQueue(true);
    expect(sent()).toEqual(['deliver:t1']);
  });

  it('one damaged entry does not harm the others and is left where it is', async () => {
    send.mockRejectedValueOnce(noSignal());
    await phone().submit(deliver('t1'));
    await AsyncStorage.setItem('@rider_unsent:broken', '{"id":"bro');
    await AsyncStorage.setItem('@rider_unsent:odd', '{"id":"odd","type":"mystery","payload":{}}');
    await AsyncStorage.setItem('@offline_queue', 'not json');
    const q = phone();
    expect(await waiting(q)).toEqual(['deliver:t1']);
    await q.processQueue(true);
    expect(await AsyncStorage.getItem('@rider_unsent:broken')).toBe('{"id":"bro');
    expect(await AsyncStorage.getItem('@offline_queue_unreadable')).toBe('not json');
  });

  it('a failed read of the storage is tried again', async () => {
    send.mockRejectedValueOnce(noSignal());
    await phone().submit(deliver());
    (AsyncStorage.getAllKeys as jest.Mock).mockRejectedValueOnce(new Error('locked'));
    const q = phone();
    expect(await q.getQueueSize()).toBe(0);
    expect(await q.getQueueSize()).toBe(1);
  });
});

describe('order and doubles', () => {
  it('per task the pickup goes before the delivery; with no signal nothing else is tried', async () => {
    send.mockRejectedValue(noSignal());
    const q = phone();
    await q.submit(pickup('t1'));
    await q.submit(deliver('t1'));
    await q.submit(deliver('t2'));
    expect(sent()).toEqual(['pickup:t1', 'pickup:t1', 'deliver:t2']); // the delivery never overtakes its pickup
    send.mockClear();
    await q.processQueue(true);
    expect(sent()).toEqual(['pickup:t1']);
    send.mockResolvedValue(undefined);
    send.mockClear();
    await q.processQueue(true);
    expect(sent()).toEqual(['pickup:t1', 'deliver:t1', 'deliver:t2']);
  });

  it('a server fault on one task does not hold back the others', async () => {
    send.mockRejectedValue(noSignal());
    const q = phone();
    await q.submit(deliver('t1'));
    await q.submit(deliver('t2'));
    send.mockImplementation(async (e) => { if (e.payload.taskId === 't1') throw answered(500, 'Internal server error'); });
    await q.processQueue(true);
    expect(await waiting(q)).toEqual(['deliver:t1']);
  });

  it('several replays at once send each entry once', async () => {
    send.mockRejectedValueOnce(noSignal()).mockRejectedValueOnce(noSignal());
    const q = phone();
    await q.submit(deliver('t1'));
    await q.submit(deliver('t2'));
    send.mockClear();
    send.mockImplementation(() => new Promise((r) => { setTimeout(r, 5); }));
    await Promise.all([q.processQueue(true), q.processQueue(), q.processQueue(true), q.submit(deliver('t1'))]);
    expect(sent().sort()).toEqual(['deliver:t1', 'deliver:t2']);
  });

  it('a delivery tapped while its pickup is being sent waits for it and then goes', async () => {
    let release: () => void = () => undefined;
    send.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    const q = phone();
    const first = q.submit(pickup());
    await new Promise((r) => { setTimeout(r, 5); });
    const second = q.submit(deliver());
    await new Promise((r) => { setTimeout(r, 5); });
    expect(sent()).toEqual(['pickup:t1']);
    release();
    expect([(await first).kind, (await second).kind]).toEqual(['sent', 'sent']);
    expect(sent()).toEqual(['pickup:t1', 'deliver:t1']);
  });

  it('delivered pressed twice is one entry with the newest details', async () => {
    send.mockRejectedValue(noSignal());
    const q = phone();
    await q.submit(deliver('t1', { proofUri: 'file://a.jpg', notes: 'one' }));
    await q.submit(deliver('t1', { proofUri: undefined, notes: 'two' }));
    await q.submit(deliver('t1', { proofUri: 'file://b.jpg' }));
    const [only, ...rest] = await q.getQueue();
    expect(rest).toEqual([]);
    expect(only.payload).toMatchObject({ notes: 'two', proofUri: 'file://b.jpg' });
    expect(discard).toHaveBeenCalledTimes(1); // the first photo is not needed any more
  });

  it('only the newest duty change is kept; a refused one is let go', async () => {
    const q = phone();
    await q.addAction('update_status', { status: 'offline' });
    await q.addAction('update_status', { status: 'available' });
    expect((await q.getQueue()).map((e) => e.payload.status)).toEqual(['available']);
    send.mockRejectedValue(answered(400, 'Invalid status'));
    await q.processQueue(true);
    expect(q.getSnapshot()).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  });
});

describe('a real refusal', () => {
  const refusedLater = async () => {
    send.mockRejectedValueOnce(noSignal());
    const q = phone();
    await q.submit(deliver());
    send.mockRejectedValue(answered(409));
    const result = await q.processQueue(true);
    await q.idle();
    return { q, result };
  };

  it('goes to "needs attention", survives a restart, and the office is told once', async () => {
    const { q, result } = await refusedLater();
    expect(result.refused).toHaveLength(1);
    expect(attention(q)[0]).toMatchObject({ refusal: { status: 409, message: 'Task is already cancelled' }, payload: { cashAmount: 3000 } });
    expect(report).toHaveBeenCalledTimes(1);
    const restarted = phone();
    await restarted.processQueue(true);
    expect(attention(restarted)).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(2); // not sent again by itself
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('the report to the office is repeated until it arrives', async () => {
    report.mockRejectedValueOnce(noSignal());
    const { q } = await refusedLater();
    expect(await q.hasWork()).toBe(true);
    await q.processQueue();
    expect(report).toHaveBeenCalledTimes(1); // waits a little
    await q.processQueue(true);
    expect(report).toHaveBeenCalledTimes(2);
    expect(await q.hasWork()).toBe(false);
  });

  it('"Try again": sent again; refused for the same reason the office is not told twice, for a new reason it is', async () => {
    const { q } = await refusedLater();
    const [{ id }] = attention(q);
    await q.retry(id);
    expect(report).toHaveBeenCalledTimes(1);
    send.mockRejectedValue(answered(404, 'Task not found'));
    await q.retry(id);
    expect(report.mock.calls.map((c) => c[1])).toEqual([id, `${id}#3`]);
    send.mockResolvedValue(undefined);
    await q.retry(id);
    expect(q.getSnapshot()).toEqual([]);
    await q.retry('unknown');
  });

  it('"Remove" takes it off the screen; if the office does not know yet it is still told', async () => {
    report.mockRejectedValue(noSignal());
    const { q } = await refusedLater();
    await q.dismiss(attention(q)[0].id);
    await q.idle();
    expect(q.getSnapshot()).toEqual([]);
    expect(await q.hasWork()).toBe(true);
    report.mockReset();
    report.mockResolvedValue(undefined);
    const restarted = phone();
    await restarted.processQueue(true);
    expect(report).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('"Remove" after the office was told deletes it', async () => {
    const { q } = await refusedLater();
    await q.dismiss(attention(q)[0].id);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    await q.dismiss('unknown');
  });

  it('refused while the rider looks at the screen: a delivery is kept and reported, a pickup is only shown', async () => {
    send.mockRejectedValue(answered(409, 'Order is cancelled and cannot be delivered'));
    const q = phone();
    expect(await q.submit(deliver('t1'))).toEqual({ kind: 'refused', status: 409, message: 'Order is cancelled and cannot be delivered' });
    await q.idle();
    expect(report).toHaveBeenCalledTimes(1);
    expect((await q.submit(pickup('t2'))).kind).toBe('refused');
    expect(attention(q).map((e) => e.payload.taskId)).toEqual(['t1']);
    // pressed again on the task screen: the same entry, no second report
    await q.submit(deliver('t1'));
    await q.idle();
    expect(attention(q)).toHaveLength(1);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('a refused pickup does not matter when the delivery behind it is accepted', async () => {
    send.mockRejectedValue(noSignal());
    const q = phone();
    await q.submit(pickup('t1'));
    await q.submit(deliver('t1'));
    await q.submit(pickup('t2'));
    send.mockImplementation(async (e) => { if (e.payload.action === 'pickup') throw answered(409, 'Order is delivered and cannot be picked up'); });
    await q.processQueue(true);
    expect(attention(q).map((e) => e.payload.taskId)).toEqual(['t2']);
    // … also when the delivery comes later
    await q.submit(deliver('t2'));
    expect(q.getSnapshot()).toEqual([]);
  });
});

describe('the delivery photo', () => {
  it('follows the delivery as an entry of its own and is retried until it is there', async () => {
    send.mockImplementation(async (e) => { if (e.payload.action === 'proof') throw noSignal(); });
    const q = phone();
    expect((await q.submit(deliver('t1', { proofUri: 'file://p.jpg' }))).kind).toBe('sent');
    await q.idle();
    expect(await waiting(q)).toEqual(['proof:t1']);
    expect(discard).not.toHaveBeenCalled();
    const restarted = phone();
    send.mockResolvedValue(undefined);
    await restarted.processQueue(true);
    await restarted.idle();
    expect(send.mock.calls[send.mock.calls.length - 1][0].payload).toMatchObject({ action: 'proof', taskId: 't1', proofUri: 'file://p.jpg' });
    expect(discard).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('a slow photo does not hold up the next delivery', async () => {
    let release: () => void = () => undefined;
    send.mockImplementation((e) => (e.payload.action === 'proof' ? new Promise<void>((r) => { release = r; }) : Promise.resolve()));
    const q = phone();
    await q.submit(deliver('t1', { proofUri: 'file://p.jpg' }));
    expect((await q.submit(deliver('t2'))).kind).toBe('sent');
    await q.processQueue(true);
    expect(await waiting(q)).toEqual(['proof:t1']);
    release();
    await q.idle();
    expect(await q.getQueueSize()).toBe(0);
  });

  it('a refused photo is shown and reported; the delivery stays done', async () => {
    send.mockImplementation(async (e) => { if (e.payload.action === 'proof') throw answered(410, 'The delivery photo is no longer on the phone'); });
    const q = phone();
    expect((await q.submit(deliver('t1', { proofUri: 'file://p.jpg' }))).kind).toBe('sent');
    await q.idle();
    expect(attention(q).map((e) => e.payload.action)).toEqual(['proof']);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('killed between "delivered" and tidying up: the delivery is sent once more, the photo stays one', async () => {
    send.mockImplementation(async (e) => { if (e.payload.action === 'proof') throw noSignal(); });
    const q = phone();
    (AsyncStorage.removeItem as jest.Mock).mockRejectedValueOnce(new Error('killed'));
    await q.submit(deliver('t1', { proofUri: 'file://p.jpg' }));
    await q.idle();
    const restarted = phone();
    expect(await waiting(restarted)).toEqual(['deliver:t1', 'proof:t1']);
    await restarted.processQueue(true);
    await restarted.idle();
    expect(await waiting(restarted)).toEqual(['proof:t1']);
  });
});
