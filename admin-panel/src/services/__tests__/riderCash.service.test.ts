import { mockApi, resetApiMocks } from './testApiMock';

jest.mock('@/services/api', () => require('./testApiMock').apiModuleMock());

import { riderCashService } from '@/services/riderCash.service';

describe('riderCashService', () => {
  beforeEach(() => resetApiMocks());

  it('reads the waiting list and one rider\'s cash', async () => {
    mockApi.get.mockResolvedValueOnce({ success: true, data: [{ id: 'h1' }] });
    expect(await riderCashService.getWaiting()).toEqual([{ id: 'h1' }]);
    expect(mockApi.get).toHaveBeenLastCalledWith('/admin/riders/cash-hand-ins');
    mockApi.get.mockResolvedValueOnce({ success: true, data: { owed: 5 } });
    expect(await riderCashService.getRiderCash('r1')).toEqual({ owed: 5 });
    expect(mockApi.get).toHaveBeenLastCalledWith('/admin/riders/r1/cash-hand-ins');
  });

  it('receives and rejects at the server\'s addresses, and passes its reason on', async () => {
    mockApi.post.mockResolvedValue({ success: true, data: { id: 's1', amount: 900 } });
    const input = { password: 'p', amount: 900, expectedOwed: 1500, handInId: 'h1', requestId: 'req-00000001', note: 'n' };
    expect(await riderCashService.receive('r1', input)).toEqual({ id: 's1', amount: 900 });
    expect(mockApi.post).toHaveBeenLastCalledWith('/admin/riders/r1/cash-settlements/receive', input);
    await riderCashService.reject('r1', 'h1', { password: 'p', reason: 'no cash' });
    expect(mockApi.post).toHaveBeenLastCalledWith('/admin/riders/r1/cash-hand-ins/h1/reject', { password: 'p', reason: 'no cash' });
    mockApi.post.mockRejectedValue({ response: { data: { message: 'The rider cancelled this hand-in.' } } });
    await expect(riderCashService.receive('r1', input)).rejects.toThrow('The rider cancelled this hand-in.');
  });
});
