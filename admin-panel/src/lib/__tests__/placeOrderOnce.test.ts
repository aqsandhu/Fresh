// Office orders: one press = one order on a weak connection, and the panel's
// copy of the shared code stays equal to the original.
import fs from 'fs';
import path from 'path';
import { placeOfficeOrder } from '@/lib/officeOrder';
import { QueuedForApproval } from '@/lib/approvalQueue';
import { api } from '@/services/api';

jest.mock('@/services/api', () => ({ api: { get: jest.fn(), post: jest.fn() } }));
const post = api.post as jest.Mock;
const get = api.get as jest.Mock;

// The shared test setup's localStorage stores nothing; the checkout id needs one that does.
const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) },
  });
});
const place = (data: object = { a: 1 }) => placeOfficeOrder('office-whatsapp', '/admin/whatsapp-orders', data);
const lost = () => new Error('Network Error');

it('is a copy of packages/shared-types/src/placeOrderOnce.ts', () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8').replace(/\r\n/g, '\n');
  const original = read('../../../../packages/shared-types/src/placeOrderOnce.ts');
  expect(read('../placeOrderOnce.ts').endsWith(original)).toBe(true);
});

it('a normal order is sent once, with its own id', async () => {
  post.mockResolvedValue({ data: { id: 'o1', orderNumber: 'ORD-1' } });
  await expect(place()).resolves.toMatchObject({ id: 'o1', outcome: 'placed' });
  expect(post).toHaveBeenCalledWith('/admin/whatsapp-orders', { a: 1, checkout_id: expect.any(String), content_tag: expect.any(String) }, { quiet: true });
  expect(get).not.toHaveBeenCalled();
});

it('the answer is lost → the order is found, not sent again', async () => {
  let tag = '';
  post.mockImplementation(async (_u: string, b: any) => { tag = b.content_tag; throw lost(); });
  get.mockImplementation(async () => ({ data: { order: { id: 'o1', orderNumber: 'ORD-1', status: 'pending' }, contentTag: tag } }));
  await expect(place()).resolves.toMatchObject({ id: 'o1', orderNumber: 'ORD-1', outcome: 'repeat' });
  expect(post).toHaveBeenCalledTimes(1);
});

it('an entry waiting for approval is an answer: not looked up, not sent again', async () => {
  post.mockRejectedValue(new QueuedForApproval('Sent to the city admin for approval.', 'req-1'));
  await expect(place()).rejects.toMatchObject({ queued: true });
  expect(post).toHaveBeenCalledTimes(1);
  expect(get).not.toHaveBeenCalled();
  expect(stored.size).toBe(0);
});

it('the next caller\'s order after an unanswered press: the staff member is asked, and can place it too', async () => {
  post.mockRejectedValueOnce(lost());
  get.mockRejectedValue(lost());
  await expect(place({ a: 1 })).rejects.toMatchObject({ unconfirmed: true });
  get.mockReset().mockResolvedValue({ data: { order: { id: 'o1', orderNumber: 'ORD-1', status: 'pending', totalAmount: 250 }, contentTag: 'first' } });
  post.mockResolvedValue({ data: { id: 'o2', orderNumber: 'ORD-2' } });
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  await expect(place({ a: 2 })).resolves.toMatchObject({ id: 'o2', outcome: 'placed' });
  expect(confirm.mock.calls[0][0]).toContain('ORD-1');
});
