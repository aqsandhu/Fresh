// The one place where staff change an order's status — one order or many.
// Any allowed status can be picked; the dialog asks only what that move needs
// (reason, rider, are the goods back) and says what happens to the cash.
import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { orderService, type BulkStatusResult, type StatusChangeInput } from '@/services/order.service';
import { isQueued } from '@/lib/approvalQueue';
import { errorView } from '@/lib/caughtError';
import { cashHolder, moveNeeds, neverSentOut, NEXT_ORDER_STATUSES } from '@/lib/orderStatus';
import { riderDispatchLabel } from '@/lib/riderLabels';
import { formatCurrency, formatOrderStatus } from '@/utils/formatters';
import type { Order, OrderStatus, Rider } from '@/types';

interface Props {
  /** One order, or the selected ones of the list. */
  orders: Order[];
  bulk: boolean;
  initialStatus?: OrderStatus;
  /** "Payment received": the office took the cash itself. */
  officeCash?: boolean;
  riders: Rider[];
  /** What this role may do (server: orders.update / cancel / assign_rider). */
  can: { update: boolean; cancel: boolean; assignRider: boolean };
  onClose: () => void;
  onDone: () => void;
}

const BULK_TARGETS: OrderStatus[] = ['confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery', 'delivered', 'cancelled'];

export const StatusChangeModal: React.FC<Props> = ({ orders, bulk, initialStatus, officeCash = false, riders, can, onClose, onDone }) => {
  const queryClient = useQueryClient();
  const first = orders[0];
  const allowed = (s: OrderStatus) =>
    s === 'cancelled' ? can.cancel : can.update && (!bulk || s !== 'out_for_delivery' || can.assignRider);
  const targets = (officeCash ? (['delivered'] as OrderStatus[]) : bulk ? BULK_TARGETS : NEXT_ORDER_STATUSES[first.status] ?? []).filter(allowed);
  const [status, setStatus] = useState<OrderStatus>(initialStatus && targets.includes(initialStatus) ? initialStatus : targets[0] ?? first.status);
  const [reasonCode, setReasonCode] = useState('');
  const [note, setNote] = useState('');
  const [riderId, setRiderId] = useState('');
  const [goods, setGoods] = useState<'back' | 'with_rider' | ''>('');
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState<BulkStatusResult | null>(null);

  // A batch asks what any of its orders would need, except what only one order can answer.
  const movable = orders.filter((o) => o.status !== status && (NEXT_ORDER_STATUSES[o.status] ?? []).includes(status));
  const needsList = (bulk ? movable : [first]).map((o) => moveNeeds(o, status));
  const needs = {
    reasons: (needsList.find((n) => n.reasons.length > 0) ?? { reasons: [] }).reasons,
    rider: needsList.some((n) => n.rider),
    goods: bulk ? null : needsList[0]?.goods ?? null,
  };
  if (officeCash && !neverSentOut(first.status)) needs.reasons = [];
  if (bulk && status === 'delivered') needs.reasons = [];

  const locked = targets.length === 0;
  const holder = officeCash ? 'you' : cashHolder(first);
  const goodsMissing = needs.goods === 'must_be_back' && goods === 'with_rider';

  const finish = () => {
    queryClient.invalidateQueries({ queryKey: ['orders'] });
    queryClient.invalidateQueries({ queryKey: ['riders'] });
    queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
    onDone();
  };

  const save = useMutation({
    mutationFn: async (change: StatusChangeInput) => {
      if (bulk) return { batch: await orderService.bulkUpdateOrderStatus(orders.map((o) => o.id), change) };
      if (officeCash) await orderService.markPaymentReceived(first.id, { reasonCode: change.reasonCode, reason: change.reason });
      else {
        const { warning } = await orderService.updateOrderStatus(first.id, change);
        if (warning) toast(warning, { icon: '⚠️', duration: 8000 });
      }
      return { batch: null };
    },
    onSuccess: ({ batch }) => {
      finish();
      if (batch && (batch.skipped.length > 0 || batch.waiting.length > 0)) { setResult(batch); return; }
      toast.success(batch ? `${batch.updated} order(s) updated successfully` : officeCash ? 'Payment received — order marked as delivered' : 'Order status updated successfully');
      onClose();
    },
    onError: (e: unknown) => {
      // Waiting for the city admin: the toast already said so.
      if (isQueued(e)) { finish(); onClose(); return; }
      setProblem(errorView(e)?.message || 'The status could not be changed.');
    },
  });

  const submit = () => {
    if (needs.reasons.length > 0 && !reasonCode) return setProblem('Choose the reason. · وجہ چنیں۔');
    if (reasonCode === 'other' && !note.trim()) return setProblem('Write the reason. · وجہ لکھیں۔');
    if (needs.rider && !riderId && !note.trim()) return setProblem('Choose the rider, or write who is taking it. · رائیڈر چنیں یا لکھیں کون لے جا رہا ہے۔');
    if (needs.goods && !goods) return setProblem('Say whether the goods are back. · بتائیں سامان واپس آیا یا نہیں۔');
    setProblem('');
    save.mutate({
      status,
      reasonCode: needs.reasons.length > 0 ? reasonCode : undefined,
      reason: note.trim() || undefined,
      riderId: needs.rider && riderId ? riderId : undefined,
      goodsReturned: needs.goods ? goods === 'back' : undefined,
    });
  };

  if (result) {
    return (
      <Modal isOpen onClose={onClose} title="What was changed" footer={<div className="flex justify-end"><Button onClick={onClose}>Close</Button></div>}>
        <p className="text-sm font-medium text-green-700">{result.updated} order(s) updated</p>
        {result.waiting.length > 0 && (
          <p className="mt-2 text-sm text-amber-700">Waiting for approval: {result.waiting.map((w) => w.orderNumber || '—').join(', ')}</p>
        )}
        {result.skipped.length > 0 && (
          <div className="mt-3">
            <p className="text-sm font-medium text-red-700">Not changed</p>
            <ul className="mt-1 space-y-1 text-sm text-gray-700">
              {result.skipped.map((s) => <li key={s.id}><strong>{s.orderNumber || 'Order'}</strong>: {s.reason}</li>)}
            </ul>
          </div>
        )}
      </Modal>
    );
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={officeCash ? `Payment received: ${first.orderNumber}` : bulk ? `Update ${orders.length} Orders` : 'Update Order Status'}
      footer={
        <div className="flex justify-end space-x-3">
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={submit} isLoading={save.isPending} disabled={locked || goodsMissing} variant={status === 'cancelled' ? 'danger' : 'primary'}>
            {officeCash ? 'Yes, I have the cash' : status === 'cancelled' ? (bulk ? 'Cancel these orders' : 'Cancel this order') : 'Update Status'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {!officeCash && (
          <Select
            label="New Status"
            value={status}
            onChange={(e) => { setStatus(e.target.value as OrderStatus); setReasonCode(''); setGoods(''); setProblem(''); }}
            options={(locked ? [first.status] : targets).map((s) => ({ value: s, label: formatOrderStatus(s) }))}
            helperText={locked ? `This order is ${formatOrderStatus(first.status).toLowerCase()} — its status can no longer be changed.` : undefined}
            disabled={locked}
          />
        )}

        {status === 'delivered' && !bulk && holder && !locked && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <strong>{formatCurrency(first.totalAmount)}</strong> cash will be counted with <strong>{holder}</strong>.
            {officeCash && first.riderId ? ` Rider ${first.riderName || ''} will not owe it.` : ''}
          </p>
        )}
        {status === 'delivered' && bulk && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Each order&apos;s cash is counted with the rider who carried it. Orders that were never sent out are left as they are.
          </p>
        )}
        {first.status === 'delivered' && !bulk && !locked && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            The sale and its cash are taken back and the goods are held for this order again. If only some items were missing, use a complaint refund or a replacement instead.
          </p>
        )}

        {needs.rider && (
          <Select
            label="Rider who takes it"
            value={riderId}
            onChange={(e) => setRiderId(e.target.value)}
            disabled={!can.assignRider}
            options={[{ value: '', label: 'Choose a rider' }, ...riders.map((r) => ({ value: r.id, label: riderDispatchLabel(r) }))]}
            helperText={riders.length === 0 ? 'No rider is on duty right now.' : undefined}
          />
        )}

        {needs.goods && (
          <fieldset>
            <legend className="text-sm font-medium text-gray-700">
              {first.riderName || 'The rider'} has the goods. Are they back in the shop? · کیا سامان دکان میں واپس آ گیا؟
            </legend>
            <div className="mt-2 space-y-2 text-sm">
              <label className="flex items-center gap-2">
                <input type="radio" name="goods" checked={goods === 'back'} onChange={() => setGoods('back')} /> Yes, they are here · ہاں، آ گیا
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="goods" checked={goods === 'with_rider'} onChange={() => setGoods('with_rider')} /> No, still with the rider · نہیں، رائیڈر کے پاس ہے
              </label>
            </div>
            {goods === 'with_rider' && (
              <p className="mt-2 text-sm text-amber-800">
                {goodsMissing
                  ? 'The order can go back to the shop only with its goods. To send it with someone else, choose the other rider in the list.'
                  : 'The rider is told to bring them back. The order stays in the "Goods with rider" list until you confirm it.'}
              </p>
            )}
          </fieldset>
        )}

        {needs.reasons.length > 0 && (
          <Select
            label="Reason"
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value)}
            options={[{ value: '', label: 'Choose the reason' }, ...needs.reasons.map((r) => ({ value: r.code, label: r.label }))]}
          />
        )}

        {!locked && (
          <div>
            <label htmlFor="status-note" className="mb-1 block text-sm font-medium text-gray-700">
              {reasonCode === 'other' || (needs.rider && !riderId) ? 'Note' : 'Note (Optional)'}
            </label>
            <textarea
              id="status-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              rows={2}
              className="w-full rounded-lg border border-gray-300 px-4 py-2 focus:border-transparent focus:ring-2 focus:ring-primary-500"
              placeholder={status === 'cancelled' ? 'The customer can read this.' : 'Kept with this change.'}
            />
          </div>
        )}
        {problem && <p role="alert" className="text-sm font-medium text-red-600">{problem}</p>}
      </div>
    </Modal>
  );
};

export default StatusChangeModal;
