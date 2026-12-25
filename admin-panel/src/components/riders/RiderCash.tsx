// ============================================================================
// Cash a rider hands to the office, the office side:
//   • WaitingHandIns — "Rider X says he handed in Rs N", until someone counts it
//   • ReceiveCashModal — owed by the books / declared by the rider / counted,
//     with the difference in red while typing
//   • CashHandOvers — the history the rider sees too
// The money rule lives on the server: owed after = owed before − received.
// ============================================================================
import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Banknote, CheckCircle2, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { useAuthContext } from '@/context/AuthContext';
import { hasPermission } from '@/lib/permissions';
import { timeAgo } from '@/lib/riderLabels';
import { errorView } from '@/lib/caughtError';
import { formatCurrency, formatDateTime } from '@/utils/formatters';
import { riderCashService, type HandOverStatus } from '@/services/riderCash.service';

const PERMISSION = 'finance.rider_cash.receive';
const paisa = (n: number) => Math.round(n * 100);
const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

interface RiderRef { id: string; fullName?: string }

/** "Rs. 600 less than he declared" */
const differenceText = (d: number, than: string) => `${formatCurrency(Math.abs(d))} ${d < 0 ? 'less' : 'more'} than ${than}`;

// ── Waiting hand-ins ────────────────────────────────────────────────────────

/** One row per waiting hand-in of the city. Nothing waits → nothing shown. */
export const WaitingHandIns: React.FC = () => {
  const { user } = useAuthContext();
  const allowed = hasPermission(user?.permissions, PERMISSION);
  const [open, setOpen] = useState<RiderRef | null>(null);
  const { data } = useQuery({
    queryKey: ['rider-cash-waiting'],
    queryFn: () => riderCashService.getWaiting(),
    enabled: allowed,
    refetchInterval: 30_000,
  });
  const rows = data || [];
  if (!allowed || (rows.length === 0 && !open)) return null;
  return (
    <>
      {rows.length > 0 && (
        <div role="region" aria-label="Cash hand-ins waiting" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 divide-y divide-amber-200">
          {rows.map((h) => (
            <div key={h.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-start gap-3 min-w-[220px] flex-1">
                <Banknote className="w-5 h-5 text-amber-700 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm text-amber-900">
                    <strong>{h.riderName}</strong> says he handed in <strong>{formatCurrency(h.declaredAmount)}</strong>
                  </p>
                  <p className="text-xs text-amber-800">
                    {timeAgo(h.createdAt)}{h.cityName ? ` · ${h.cityName}` : ''}{h.note ? ` · “${h.note}”` : ''}
                  </p>
                </div>
              </div>
              <Button size="sm" onClick={() => setOpen({ id: h.riderId, fullName: h.riderName })}>Count and confirm</Button>
            </div>
          ))}
        </div>
      )}
      {open && <ReceiveCashModal rider={open} onClose={() => setOpen(null)} onDone={() => setOpen(null)} />}
    </>
  );
};

// ── Receive / reject ────────────────────────────────────────────────────────

const Line: React.FC<{ label: string; value: string; hint?: string; tone?: string }> = ({ label, value, hint, tone = 'text-gray-900' }) => (
  <div className="flex items-start justify-between gap-3 py-2">
    <div>
      <p className="text-sm text-gray-600">{label}</p>
      {hint && <p className="text-xs text-gray-500">{hint}</p>}
    </div>
    <p className={`text-lg font-semibold whitespace-nowrap ${tone}`}>{value}</p>
  </div>
);

export const ReceiveCashModal: React.FC<{ rider: RiderRef; onClose: () => void; onDone: () => void | Promise<void> }> = ({ rider, onClose, onDone }) => {
  const qc = useQueryClient();
  const requestId = useRef(newId());
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [password, setPassword] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [problem, setProblem] = useState('');
  const { data: cash, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['rider-cash', rider.id],
    queryFn: () => riderCashService.getRiderCash(rider.id),
    staleTime: 0,
  });

  const refreshAll = () => {
    for (const queryKey of [['rider-cash', rider.id], ['rider-cash-waiting'], ['rider-stats', rider.id], ['badge-counts']]) {
      qc.invalidateQueries({ queryKey });
    }
  };
  const failed = (e: unknown, fallback: string) => {
    setProblem(errorView(e)?.message || fallback);
    // The balance may have moved, or a colleague was quicker: show it as it is now.
    void refetch();
  };

  const owed = cash?.owed ?? 0;
  const waiting = cash?.waiting ?? null;
  const partial = cash?.supported !== false;
  const amount = partial ? (/^\d+(\.\d{1,2})?$/.test(counted.trim()) ? Number(counted) : null) : owed;
  const declared = waiting?.declared ?? null;
  const vsDeclared = amount !== null && declared !== null ? (paisa(amount) - paisa(declared)) / 100 : 0;
  const vsOwed = amount !== null ? (paisa(amount) - paisa(owed)) / 100 : 0;
  const noteNeeded = rejecting || vsDeclared !== 0 || vsOwed !== 0;
  const noteOk = !noteNeeded || note.trim().length >= 3;

  const receive = useMutation({
    mutationFn: () => riderCashService.receive(rider.id, {
      password,
      note: note.trim() || undefined,
      expectedOwed: owed,
      ...(partial ? { amount: amount ?? undefined, handInId: waiting?.handInId ?? undefined, requestId: requestId.current } : {}),
    }),
    onSuccess: async (r) => {
      toast.success(r.alreadyDone ? `Already recorded: ${formatCurrency(r.amount)}` : `Received ${formatCurrency(r.amount)}`);
      refreshAll();
      await onDone();
    },
    onError: (e: unknown) => failed(e, 'Failed to receive cash'),
  });
  const reject = useMutation({
    mutationFn: () => riderCashService.reject(rider.id, waiting?.handInId ?? '', { password, reason: note.trim() }),
    onSuccess: async () => {
      toast.success('Hand-in rejected — the rider was told');
      refreshAll();
      await onDone();
    },
    onError: (e: unknown) => failed(e, 'Failed to reject the hand-in'),
  });
  const busy = receive.isPending || reject.isPending;
  const canReceive = !!password && amount !== null && amount > 0 && vsOwed <= 0 && noteOk && !busy;

  return (
    <Modal isOpen onClose={onClose} title={`Receive cash from ${rider.fullName || 'rider'}`}
      footer={cash && (
        <div className="flex flex-wrap justify-end gap-3">
          {rejecting ? (
            <>
              <Button variant="outline" onClick={() => { setRejecting(false); setProblem(''); }}>Back</Button>
              <Button variant="danger" onClick={() => { setProblem(''); reject.mutate(); }} disabled={!password || !noteOk || busy} isLoading={reject.isPending}>Reject hand-in</Button>
            </>
          ) : (
            <>
              {waiting && <Button variant="outline" onClick={() => { setRejecting(true); setProblem(''); }}>No cash given</Button>}
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button onClick={() => { setProblem(''); receive.mutate(); }} disabled={!canReceive} isLoading={receive.isPending}>Confirm receipt</Button>
            </>
          )}
        </div>
      )}>
      {isLoading ? (
        <div className="flex justify-center py-10"><Loader2 className="w-7 h-7 animate-spin text-primary-600" /></div>
      ) : isError || !cash ? (
        <p className="py-6 text-center text-red-600">{errorView(error)?.message || 'Failed to load the rider\'s cash'}</p>
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border border-gray-200 px-4 divide-y divide-gray-100">
            <Line label="Owed by the books" value={formatCurrency(owed)}
              hint={`${cash.deliveries} delivery(ies): cash minus the rider's pay, plus atta${cash.oldestAt ? ` · oldest ${timeAgo(cash.oldestAt)}` : ''}`} />
            {waiting ? (
              <Line label="Declared by the rider" value={formatCurrency(waiting.declared)}
                hint={`${formatDateTime(waiting.at)}${waiting.riderNote ? ` · “${waiting.riderNote}”` : ''}`} />
            ) : (
              <p className="py-2 text-sm text-gray-500">The rider has not sent a hand-in from his app.</p>
            )}
          </div>

          {rejecting ? (
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
              The rider will read your reason. He still owes {formatCurrency(owed)}.
            </p>
          ) : partial ? (
            <>
              <Input label="Counted: amount received (Rs.)" type="number" min={0} step="0.01" inputMode="decimal" required
                value={counted} onChange={(e) => setCounted(e.target.value)} placeholder="Count the cash, then type it here"
                error={counted && amount === null ? 'Type the amount in rupees, e.g. 1250' : undefined} />
              {amount !== null && (
                <div role="status" className="space-y-1 text-sm">
                  {vsOwed > 0 ? (
                    <p className="flex gap-2 text-red-700 font-semibold">
                      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>{differenceText(vsOwed, 'he owes')}. Give the extra back, or have him send his unsent deliveries first.</span>
                    </p>
                  ) : (
                    <>
                      {declared !== null && (vsDeclared !== 0 ? (
                        <p className="flex gap-2 text-red-700 font-semibold">
                          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                          <span>Difference: {differenceText(vsDeclared, 'he declared')}. The rider and the owner will see it.</span>
                        </p>
                      ) : (
                        <p className="flex gap-2 text-green-700"><CheckCircle2 className="w-4 h-4 mt-0.5" /> Same as the rider declared.</p>
                      ))}
                      {vsOwed < 0 && <p className="text-red-700">{formatCurrency(-vsOwed)} stays owed by the rider.</p>}
                    </>
                  )}
                </div>
              )}
            </>
          ) : (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
              Count {formatCurrency(owed)}. Receiving a part needs database migration 82 — run migrate:sql on the server.
            </p>
          )}

          <div>
            <label htmlFor="ridercash-note" className="block text-sm font-medium text-gray-700 mb-1">
              {rejecting ? 'Reason (required)' : noteNeeded ? 'Note (required — the amounts differ)' : 'Note (optional)'}
            </label>
            <textarea id="ridercash-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={300}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500" />
          </div>
          <Input label="Your admin password" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            placeholder={rejecting ? 'Confirms that no cash was given' : 'Confirms you received the cash'} />
          {problem && <p role="alert" className="text-sm text-red-700">{problem}</p>}
        </div>
      )}
    </Modal>
  );
};

// ── History ─────────────────────────────────────────────────────────────────

const STATUS: Record<HandOverStatus, { label: string; variant: 'success' | 'error' | 'warning' | 'default' }> = {
  waiting: { label: 'Waiting', variant: 'warning' },
  received: { label: 'Received', variant: 'success' },
  received_with_difference: { label: 'Received with difference', variant: 'error' },
  rejected: { label: 'Rejected', variant: 'error' },
  cancelled: { label: 'Cancelled by rider', variant: 'default' },
};

export const CashHandOvers: React.FC<{ riderId: string }> = ({ riderId }) => {
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['rider-cash', riderId], queryFn: () => riderCashService.getRiderCash(riderId) });
  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="w-7 h-7 animate-spin text-primary-600" /></div>;
  if (isError || !data) return <Card className="text-center py-10 text-red-600">{errorView(error)?.message || 'Failed to load cash hand-overs'}</Card>;
  return (
    <>
      {data.waiting && (
        <p className="mb-3 text-sm text-amber-800">
          Waiting: declared {formatCurrency(data.waiting.declared)} on {formatDateTime(data.waiting.at)} — not counted yet.
        </p>
      )}
      {data.history.length === 0 ? (
        <Card className="text-center py-10 text-gray-500">No cash received from this rider yet.</Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-500 border-b">
                  {['Date', 'Declared', 'Received', 'Difference', 'Still owed after', 'Status', 'By', 'Note'].map((h) => <th key={h} className="py-2 pr-4 whitespace-nowrap">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.history.map((s) => (
                  <tr key={s.id} className="border-b last:border-0 align-top">
                    <td className="py-2 pr-4 whitespace-nowrap">{formatDateTime(s.decidedAt || s.at)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">{s.declared === null ? '—' : formatCurrency(s.declared)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap font-semibold">
                      {s.received === null ? '—' : formatCurrency(s.received)}
                      {s.received !== null && <span className="block text-xs font-normal text-gray-500">{s.orderCount} order(s){s.attaCount ? ` + ${s.attaCount} atta` : ''}</span>}
                    </td>
                    <td className={`py-2 pr-4 whitespace-nowrap ${s.difference ? 'font-semibold text-red-600' : 'text-gray-500'}`}>
                      {s.difference === null ? '—' : s.difference === 0 ? '0' : `${s.difference > 0 ? '+ ' : '− '}${formatCurrency(Math.abs(s.difference))}`}
                    </td>
                    <td className="py-2 pr-4 whitespace-nowrap">{s.stillOwed === null ? '—' : formatCurrency(s.stillOwed)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap"><Badge size="sm" variant={STATUS[s.status]?.variant}>{STATUS[s.status]?.label ?? s.status}</Badge></td>
                    <td className="py-2 pr-4">{s.receivedByName || '—'}</td>
                    <td className="py-2 text-gray-600">
                      {s.riderNote && <p>Rider: {s.riderNote}</p>}
                      {s.officeNote && <p>Office: {s.officeNote}</p>}
                      {!s.riderNote && !s.officeNote && '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
};
