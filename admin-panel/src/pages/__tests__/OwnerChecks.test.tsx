// The owner reads rider cash differences in words: in the daily check and in
// the audit log.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { OwnerChecks } from '@/pages/OwnerChecks';
import { ownerChecksService } from '@/services/ownerChecks.service';

jest.mock('@/components/layout', () => ({ Layout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
jest.mock('@/services/ownerChecks.service', () => ({ ownerChecksService: { getWatchdog: jest.fn(), runWatchdog: jest.fn(), getAuditLogs: jest.fn() } }));
jest.mock('@/services/stock.service', () => ({ stockService: { listCounts: jest.fn().mockResolvedValue([]) } }));
const svc = ownerChecksService as jest.Mocked<typeof ownerChecksService>;

it('shows who declared what and who received what', async () => {
  svc.getWatchdog.mockResolvedValue({
    latest: {
      id: 'w', runAt: new Date().toISOString(), windowFrom: null, anomalyCount: 3,
      summary: {
        goodsNotBack: [{ orderNumber: 'ORD-9', rider: 'Bilal', value: 800, since: '2026-12-20' }],
        riderCash: {
          differences: [
            { rider: 'Bilal', receivedByName: 'Sana', status: 'received', declared: 1500, received: 900, difference: -600, note: 'counted twice' },
            { rider: 'Omar', receivedByName: 'Sana', status: 'rejected', declared: 400, received: 0, difference: -400, note: 'never came' },
          ],
          mismatches: [{ rider: 'Ali', received: 11, lines: 0 }],
        },
      },
    },
    history: [],
  });
  svc.getAuditLogs.mockResolvedValue([{
    id: 'l', action: 'Rider cash differs', adminId: 'a', adminName: 'Sana', resource: 'rider_cash', resourceId: 's', oldData: null,
    newData: { declared: 1500, received: 900 }, status: 'failed', errorMessage: 'Bilal declared Rs 1,500, office received Rs 900', ipAddress: null, createdAt: new Date().toISOString(),
  }]);
  render(<OwnerChecks />);
  expect(await screen.findByText('Rider Bilal declared Rs. 1,500, Sana received Rs. 900 — difference Rs. 600 (“counted twice”).')).toBeInTheDocument();
  expect(screen.getByText('Rider Omar says he handed in Rs. 400; Sana says no cash was given (“never came”).')).toBeInTheDocument();
  expect(screen.getByText(/Cash received from rider Ali \(Rs. 11\) does not match/)).toBeInTheDocument();
  expect(screen.getByText(/Order ORD-9 \(Rs\. 800\) was cancelled on the road; the goods are still with rider Bilal/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Audit log/ }));
  expect(await screen.findByText('Bilal declared Rs 1,500, office received Rs 900')).toBeInTheDocument(); // not "failed: …"
});
