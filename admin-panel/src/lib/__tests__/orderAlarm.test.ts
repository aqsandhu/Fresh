// The new-order alarm: which orders ring, and until when.
import { OrderAlarm, POLL_MS, POLL_RETRY_MS, RING_EVERY_MS, type PendingOrder } from '@/lib/orderAlarm';
import { markOrdersSeen } from '@/lib/seenOrders';

const NOW = new Date('2026-12-25T10:00:00Z').getTime();
const HOUR = 3600_000;
let counter = 0;
const order = (ageMs = 60_000, over: Partial<PendingOrder> = {}): PendingOrder => {
  counter += 1;
  return { id: `id-${counter}`, orderNumber: `ORD-${counter}`, placedAt: new Date(Date.now() - ageMs).toISOString(), ...over };
};

let store: Record<string, string>;
let pending: PendingOrder[];
let online: boolean;
let alarm: OrderAlarm;
const ring = jest.fn();
const onNewOrders = jest.fn();
const onListChanged = jest.fn();
const fetchPending = jest.fn();

const tick = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const ringingNow = () => alarm.getState().ringing.map((o) => o.orderNumber);
const newAlarm = () => new OrderAlarm({ fetchPending, ring, onNewOrders, onListChanged });

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  store = {};
  (localStorage.getItem as jest.Mock).mockImplementation((k: string) => store[k] ?? null);
  (localStorage.setItem as jest.Mock).mockImplementation((k: string, v: string) => { store[k] = v; });
  pending = [];
  online = true;
  fetchPending.mockImplementation(async () => {
    if (!online) throw new Error('Network Error');
    return { orders: [...pending], total: pending.length };
  });
  alarm = newAlarm();
});
afterEach(() => {
  alarm.stop();
  jest.useRealTimers();
});

it('rings every few seconds until the order is opened', async () => {
  const o = order();
  pending = [o];
  alarm.start();
  await tick(0);
  expect(ring).toHaveBeenCalledTimes(1);
  await tick(4 * RING_EVERY_MS);
  expect(ring).toHaveBeenCalledTimes(5);
  markOrdersSeen([o.id]); // what opening the order does
  expect(ringingNow()).toEqual([]);
  await tick(60_000);
  expect(ring).toHaveBeenCalledTimes(5);
  expect(alarm.getState().pendingTotal).toBe(1); // still counted
});

it('goes on for the second order when only the first was looked at', async () => {
  const [a, b] = [order(120_000), order()];
  pending = [b, a];
  alarm.start();
  await tick(0);
  expect(ringingNow()).toEqual([a.orderNumber, b.orderNumber]); // oldest first
  markOrdersSeen([a.id]);
  expect(ringingNow()).toEqual([b.orderNumber]);
  ring.mockClear();
  await tick(2 * RING_EVERY_MS);
  expect(ring).toHaveBeenCalledTimes(2);
});

it('stops when the order was handled on another computer', async () => {
  pending = [order()];
  alarm.start();
  await tick(0);
  pending = []; // confirmed elsewhere: no longer pending
  await alarm.refresh(); // the live status event
  ring.mockClear();
  await tick(60_000);
  expect(ring).not.toHaveBeenCalled();
});

it('works without any live connection: a new order is found by the regular check', async () => {
  alarm.start();
  await tick(0);
  expect(ring).not.toHaveBeenCalled();
  const o = order(0);
  pending = [o];
  await tick(POLL_MS);
  expect(ring).toHaveBeenCalledTimes(1);
  expect(onNewOrders).toHaveBeenCalledWith([o]);
  expect(onListChanged).toHaveBeenCalledTimes(1);
  await tick(POLL_MS); // nothing new: the lists are not reloaded again
  expect(onListChanged).toHaveBeenCalledTimes(1);
});

it('orders that came during a long outage ring as soon as the server answers', async () => {
  alarm.start();
  await tick(0);
  online = false;
  await tick(30 * 60_000);
  expect(alarm.getState().failures).toBeGreaterThan(2);
  expect(ring).not.toHaveBeenCalled();
  pending = [order(20 * 60_000), order(5 * 60_000)];
  online = true;
  await tick(POLL_RETRY_MS);
  expect(alarm.getState()).toMatchObject({ failures: 0, pendingTotal: 2 });
  expect(ringingNow()).toHaveLength(2);
  expect(ring).toHaveBeenCalled();
  expect(onListChanged).toHaveBeenCalled();
});

it('keeps ringing while the line is down', async () => {
  pending = [order()];
  alarm.start();
  await tick(0);
  online = false;
  ring.mockClear();
  await tick(60_000);
  expect(ring).toHaveBeenCalledTimes(12);
});

it('after a reload: a seen order stays quiet, an unseen one rings again', async () => {
  const [seen, unseen] = [order(), order()];
  pending = [seen, unseen];
  markOrdersSeen([seen.id]);
  alarm.start();
  await tick(0);
  alarm.stop();
  alarm = newAlarm(); // the page was reloaded
  alarm.start();
  await tick(0);
  expect(ringingNow()).toEqual([unseen.orderNumber]);
});

it('an order seen in another tab stops here too', async () => {
  const o = order();
  pending = [o];
  alarm.start();
  await tick(0);
  store['freshbazar-admin-seen-orders'] = JSON.stringify({ [o.id]: Date.now() });
  window.dispatchEvent(new StorageEvent('storage', { key: 'freshbazar-admin-seen-orders' }));
  expect(ringingNow()).toEqual([]);
});

describe('old orders', () => {
  it('one forgotten since yesterday is counted but does not ring; one of last night does', async () => {
    const lastNight = order(11 * HOUR);
    pending = [lastNight, order(25 * HOUR)];
    alarm.start();
    await tick(0);
    expect(ringingNow()).toEqual([lastNight.orderNumber]);
    expect(alarm.getState().pendingTotal).toBe(2);
  });

  it('nobody looks for a whole day: it stops by itself', async () => {
    pending = [order(0)];
    alarm.start();
    await tick(0);
    jest.setSystemTime(NOW + 23 * HOUR);
    await tick(RING_EVERY_MS);
    expect(ringingNow()).toHaveLength(1);
    jest.setSystemTime(NOW + 24 * HOUR);
    await tick(RING_EVERY_MS);
    expect(ringingNow()).toEqual([]);
  });

  it('a computer clock that is days ahead does not silence an order that just came', async () => {
    pending = [order(72 * HOUR)];
    alarm.start();
    await tick(0);
    expect(ringingNow()).toEqual([]);
    const fresh = order(71 * HOUR);
    pending = [fresh, ...pending];
    await tick(POLL_MS);
    expect(ringingNow()).toEqual([fresh.orderNumber]);
  });
});

describe('live announcements', () => {
  it('reads the list at once', async () => {
    alarm.start();
    await tick(0);
    const o = order(0);
    pending = [o];
    alarm.orderArrived(o);
    await tick(0);
    expect(ring).toHaveBeenCalledTimes(1);
  });

  it('an order of a city that is not selected does not ring', async () => {
    alarm.start();
    await tick(0);
    alarm.orderArrived(order(0)); // announced, but not in this city's list
    await tick(60_000);
    expect(ring).not.toHaveBeenCalled();
  });

  it('rings on the announcement alone when the list cannot be read', async () => {
    alarm.start();
    await tick(0);
    online = false;
    const o = order(0);
    alarm.orderArrived(o);
    await tick(0);
    expect(ringingNow()).toEqual([o.orderNumber]);
    expect(ring).toHaveBeenCalledTimes(1);
  });

  it('one that comes while the list is being read is not missed', async () => {
    let answer: (v: unknown) => void = () => undefined;
    fetchPending.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    alarm.start();
    const o = order(0);
    pending = [o];
    alarm.orderArrived(o);
    expect(fetchPending).toHaveBeenCalledTimes(1);
    answer({ orders: [], total: 0 }); // made before the order existed
    await tick(0);
    expect(fetchPending).toHaveBeenCalledTimes(2);
    expect(ringingNow()).toEqual([o.orderNumber]);
  });
});

it('after stop() nothing rings or reads any more, also not an answer still on its way', async () => {
  let answer: (v: unknown) => void = () => undefined;
  fetchPending.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  alarm.start();
  alarm.stop();
  answer({ orders: [order()], total: 1 });
  await tick(5 * 60_000);
  expect(ring).not.toHaveBeenCalled();
  expect(fetchPending).toHaveBeenCalledTimes(1);
});
