// Cash a rider hands in: the waiting row, the count dialog (owed / declared /
// counted, the difference while typing, when a note is needed, what is sent),
// rejecting, and the history both sides see.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { CashHandOvers, ReceiveCashModal, WaitingHandIns } from '@/components/riders/RiderCash';
import { riderCashService, type CashHandOver, type RiderCash } from '@/services/riderCash.service';

const mockUser = { permissions: ['finance.rider_cash.receive'] };
jest.mock('@/context/AuthContext', () => ({ useAuthContext: () => ({ user: mockUser }) }));
jest.mock('react-hot-toast', () => ({ __esModule: true, default: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
jest.mock('@/services/riderCash.service', () => ({ riderCashService: { getWaiting: jest.fn(), getRiderCash: jest.fn(), receive: jest.fn(), reject: jest.fn() } }));
const toast = require('react-hot-toast').default;
const svc = riderCashService as jest.Mocked<typeof riderCashService>;

const row = (over: Partial<CashHandOver>): CashHandOver => ({
  id: 'x', handInId: 'h1', status: 'waiting', at: '2026-12-25T08:00:00Z', decidedAt: null, declared: 1500, received: null, difference: null,
  owedBefore: null, stillOwed: null, receivedByName: null, riderNote: null, officeNote: null, orderCount: 0, attaCount: 0, ...over,
});
const cash = (over: Partial<RiderCash> = {}): RiderCash => ({
  supported: true, owed: 1500.5, deliveries: 3, oldestAt: null, waiting: row({ declared: 1500, riderNote: 'two bundles' }), history: [], ...over,
});
const rider = { id: 'r1', fullName: 'Bilal Rider' };

beforeEach(() => {
  mockUser.permissions = ['finance.rider_cash.receive'];
  svc.getWaiting.mockResolvedValue([{ id: 'h1', riderId: 'r1', riderName: 'Bilal Rider', declaredAmount: 1500, note: 'two bundles', createdAt: new Date().toISOString() }]);
  svc.getRiderCash.mockResolvedValue(cash());
  svc.receive.mockResolvedValue({ id: 's1', amount: 1500.5 });
  svc.reject.mockResolvedValue(undefined);
});

const openDialog = async () => {
  const onDone = jest.fn();
  render(<ReceiveCashModal rider={rider} onClose={jest.fn()} onDone={onDone} />);
  const field = await screen.findByLabelText(/Counted: amount received/);
  const count = (v: string) => fireEvent.change(field, { target: { value: v } });
  const note = (v: string) => fireEvent.change(document.getElementById('ridercash-note') as HTMLElement, { target: { value: v } });
  const password = () => fireEvent.change(screen.getByLabelText('Your admin password'), { target: { value: 'Manager123' } });
  const confirm = () => screen.getByRole('button', { name: 'Confirm receipt' });
  return { onDone, count, note, password, confirm, field };
};

describe('the waiting row', () => {
  it('says who handed in how much and opens the count dialog', async () => {
    render(<WaitingHandIns />);
    const region = await screen.findByRole('region', { name: 'Cash hand-ins waiting' });
    expect(region).toHaveTextContent('Bilal Rider says he handed in Rs. 1,500');
    expect(region).toHaveTextContent('two bundles');
    fireEvent.click(within(region).getByRole('button', { name: 'Count and confirm' }));
    expect(await screen.findByRole('dialog', { name: 'Receive cash from Bilal Rider' })).toBeInTheDocument();
  });

  it('is not even asked for without the permission', () => {
    mockUser.permissions = ['riders.view'];
    const { container } = render(<WaitingHandIns />);
    expect(container).toBeEmptyDOMElement();
    expect(svc.getWaiting).not.toHaveBeenCalled();
  });
});

describe('the count dialog', () => {
  it('shows both numbers, leaves the count empty, and sends what was counted', async () => {
    const d = await openDialog();
    expect(screen.getByText('Rs. 1,500.50')).toBeInTheDocument();
    expect(screen.getByText('Rs. 1,500')).toBeInTheDocument();
    expect(d.field).toHaveValue(null); // the admin counts; nothing is filled in for him
    d.password();
    expect(d.confirm()).toBeDisabled();

    d.count('1500');
    expect(screen.getByText('Same as the rider declared.')).toBeInTheDocument();
    expect(screen.getByText('Rs. 0.50 stays owed by the rider.')).toBeInTheDocument();
    expect(d.confirm()).toBeDisabled(); // less than owed: a note is required
    d.note('coins');
    fireEvent.click(d.confirm());
    await waitFor(() => expect(d.onDone).toHaveBeenCalled());
    expect(svc.receive).toHaveBeenCalledWith('r1', { password: 'Manager123', note: 'coins', expectedOwed: 1500.5, amount: 1500, handInId: 'h1', requestId: expect.stringMatching(/^[\w-]{8,80}$/) });
    expect(useQueryClient().invalidateQueries).toHaveBeenCalledWith({ queryKey: ['badge-counts'] });
  });

  it('the difference is shown in red while typing; a note is required; more than owed is blocked', async () => {
    const d = await openDialog();
    d.password();
    d.count('900');
    const warning = screen.getByText('Difference: Rs. 600 less than he declared. The rider and the owner will see it.');
    expect(warning.closest('p')).toHaveClass('text-red-700');
    expect(screen.getByText('Rs. 600.50 stays owed by the rider.')).toBeInTheDocument();
    expect(screen.getByText('Note (required — the amounts differ)')).toBeInTheDocument();
    expect(d.confirm()).toBeDisabled();
    d.note('counted twice');
    expect(d.confirm()).toBeEnabled();
    d.count('1600');
    expect(screen.getByText(/Rs. 99.50 more than he owes. Give the extra back/)).toBeInTheDocument();
    expect(d.confirm()).toBeDisabled();
    for (const bad of ['', '0', '-5', '1.234']) { d.count(bad); expect(d.confirm()).toBeDisabled(); }
  });

  it('a refusal stays on the screen, the balance is read again, and the same dialog keeps its request id', async () => {
    svc.receive.mockRejectedValueOnce(new Error('The balance changed while you were counting: the books now say Rs 2,000.'));
    const d = await openDialog();
    d.password(); d.count('1500.5'); d.note('all of it');
    svc.getRiderCash.mockResolvedValue(cash({ owed: 2000 }));
    fireEvent.click(d.confirm());
    expect(await screen.findByRole('alert')).toHaveTextContent('the books now say Rs 2,000');
    expect(d.onDone).not.toHaveBeenCalled();
    await screen.findByText('Rs. 499.50 stays owed by the rider.');
    svc.receive.mockResolvedValueOnce({ id: 's1', amount: 900, alreadyDone: true });
    fireEvent.click(d.confirm());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Already recorded: Rs. 900'));
    const [first, second] = svc.receive.mock.calls.map((c) => c[1]);
    expect(second.requestId).toBe(first.requestId);
    expect(second.expectedOwed).toBe(2000);
  });

  it('"No cash given" needs a reason and the password', async () => {
    const d = await openDialog();
    fireEvent.click(screen.getByRole('button', { name: 'No cash given' }));
    const go = screen.getByRole('button', { name: 'Reject hand-in' });
    expect(go).toBeDisabled();
    d.password(); d.note('he never came to the office');
    fireEvent.click(go);
    await waitFor(() => expect(svc.reject).toHaveBeenCalledWith('r1', 'h1', { password: 'Manager123', reason: 'he never came to the office' }));
    expect(d.onDone).toHaveBeenCalled();
    expect(svc.receive).not.toHaveBeenCalled();
  });

  it('a server without migration 82: only the whole balance, as before', async () => {
    svc.getRiderCash.mockResolvedValue(cash({ supported: false, waiting: null, owed: 700 }));
    render(<ReceiveCashModal rider={rider} onClose={jest.fn()} onDone={jest.fn()} />);
    await screen.findByText(/needs database migration 82/);
    expect(screen.queryByLabelText(/Counted/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Your admin password'), { target: { value: 'Manager123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm receipt' }));
    await waitFor(() => expect(svc.receive).toHaveBeenCalledWith('r1', { password: 'Manager123', note: undefined, expectedOwed: 700 }));
  });
});

it('the history shows declared, received and a red difference', async () => {
  svc.getRiderCash.mockResolvedValue(cash({
    waiting: null,
    history: [
      row({ id: 'a', status: 'received_with_difference', received: 900, difference: -600, stillOwed: 600, receivedByName: 'Sana', officeNote: 'counted twice', orderCount: 2, attaCount: 1 }),
      row({ id: 'b', status: 'rejected', receivedByName: 'Omar', officeNote: 'no cash given' }),
      row({ id: 'c', handInId: null, status: 'received', declared: null, received: 800, orderCount: 1 }),
    ],
  }));
  render(<CashHandOvers riderId="r1" />);
  const rows = (await screen.findAllByRole('row')).slice(1);
  expect(rows[0]).toHaveTextContent('Rs. 1,500');
  expect(rows[0]).toHaveTextContent('2 order(s) + 1 atta');
  expect(within(rows[0]).getByText('− Rs. 600')).toHaveClass('text-red-600');
  expect(rows[0]).toHaveTextContent('Received with differenceSanaOffice: counted twice');
  expect(rows[1]).toHaveTextContent('RejectedOmarOffice: no cash given');
  expect(rows[2]).toHaveTextContent('Received—');
});
