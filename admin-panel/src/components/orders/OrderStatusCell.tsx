// Status column of the orders table: a list to change the status right there.
import React from 'react';
import { Badge } from '@/components/ui/Badge';
import { NEXT_ORDER_STATUSES } from '@/lib/orderStatus';
import { formatOrderStatus, getOrderStatusColor } from '@/utils/formatters';
import type { Order, OrderStatus } from '@/types';

interface Props {
  order: Order;
  can: { update: boolean; cancel: boolean };
  busy: boolean;
  onPick: (order: Order, status: OrderStatus) => void;
  onGoods: (order: Order) => void;
}

export const OrderStatusCell: React.FC<Props> = ({ order, can, busy, onPick, onGoods }) => {
  const color = getOrderStatusColor(order.status);
  const moves = (NEXT_ORDER_STATUSES[order.status] ?? []).filter((s) => (s === 'cancelled' ? can.cancel : can.update));
  return (
    <div>
      {moves.length === 0 ? (
        <Badge className={`${color.bg} ${color.text}`}>{formatOrderStatus(order.status)}</Badge>
      ) : (
        <select
          aria-label={`Change the status of order ${order.orderNumber}`}
          value={order.status}
          disabled={busy}
          onChange={(e) => onPick(order, e.target.value as OrderStatus)}
          className={`cursor-pointer rounded-full border-0 py-1 pl-3 pr-8 text-xs font-medium focus:ring-2 focus:ring-primary-500 ${color.bg} ${color.text}`}
        >
          <option value={order.status}>{formatOrderStatus(order.status)}</option>
          {moves.map((s) => (
            <option key={s} value={s} className="bg-white text-gray-900">{`→ ${formatOrderStatus(s)}`}</option>
          ))}
        </select>
      )}
      {order.goodsDue && (
        <button
          type="button"
          onClick={() => onGoods(order)}
          disabled={!can.update}
          className="mt-1 block rounded bg-red-50 px-2 py-0.5 text-left text-[11px] font-semibold text-red-700 hover:bg-red-100"
        >
          Goods with {order.goodsDueRiderName || 'rider'}
        </button>
      )}
    </div>
  );
};
