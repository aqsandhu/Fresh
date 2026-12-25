// An order was cancelled while the rider carried it: did the goods come back?
import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { orderService } from '@/services/order.service';
import { isQueued } from '@/lib/approvalQueue';
import { errorView } from '@/lib/caughtError';
import { formatCurrency } from '@/utils/formatters';
import type { Order } from '@/types';

export const GoodsDueModal: React.FC<{ order: Order; onClose: () => void }> = ({ order, onClose }) => {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const close = useMutation({
    mutationFn: (outcome: 'returned' | 'missing') => orderService.closeGoodsDue(order.id, outcome, note.trim() || undefined),
    onSuccess: (_d, outcome) => {
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
      toast.success(outcome === 'returned' ? 'Goods are back in stock' : 'Goods written off');
      onClose();
    },
    onError: (e: unknown) => (isQueued(e) ? onClose() : setProblem(errorView(e)?.message || 'Could not be saved.')),
  });
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Goods of order ${order.orderNumber}`}
      footer={
        <div className="flex flex-wrap justify-end gap-3">
          <Button
            variant="outline"
            disabled={close.isPending}
            onClick={() => (note.trim() ? close.mutate('missing') : setProblem('Write what happened to the goods. · لکھیں کہ سامان کا کیا ہوا۔'))}
          >
            Never came back
          </Button>
          <Button onClick={() => close.mutate('returned')} isLoading={close.isPending}>Yes, goods are back</Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm text-gray-700">
        <p>
          This order was cancelled while <strong>{order.goodsDueRiderName || 'the rider'}</strong> had the goods
          ({formatCurrency(order.totalAmount)}). They stay reserved until you confirm what happened.
        </p>
        <p>کیا رائیڈر سامان دکان پر واپس لے آیا ہے؟</p>
        <label htmlFor="goods-note" className="block font-medium">Note</label>
        <textarea
          id="goods-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={300}
          rows={2}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 focus:ring-2 focus:ring-primary-500"
          placeholder="Needed if the goods never came back"
        />
        {problem && <p role="alert" className="font-medium text-red-600">{problem}</p>}
      </div>
    </Modal>
  );
};
