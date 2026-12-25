// Who changed this order's status, when and why (server: order_status_history).
import React from 'react';
import { formatDateTime, formatOrderStatus } from '@/utils/formatters';
import type { Order, OrderStatus } from '@/types';

const ROLE: Record<string, string> = { office: 'Office', rider: 'Rider', customer: 'Customer', ocp: 'Collection point', system: 'System' };
const CASH: Record<string, string> = { office: 'cash with the office', rider: 'cash with the rider', ocp: 'cash with the collection point' };

export const StatusHistory: React.FC<{ order: Order }> = ({ order }) => {
  const history = order.statusHistory ?? [];
  // Orders from before the record existed: only the times are known.
  const times = [
    ['Placed', order.placedAt], ['Confirmed', order.confirmedAt], ['Preparing', order.preparingAt], ['Ready', order.readyAt],
    ['Out for Delivery', order.outForDeliveryAt], ['Delivered', order.deliveredAt], ['Cancelled', order.cancelledAt],
  ].filter(([, at]) => at) as [string, string][];
  return (
    <div>
      <h4 className="text-sm font-medium text-gray-500 uppercase mb-3">Timeline</h4>
      {history.length === 0 ? (
        <div className="space-y-2 text-sm">
          {times.map(([label, at]) => (
            <div key={label} className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-primary-500" />
              <span className="font-medium w-36">{label}</span>
              <span className="text-gray-500">{formatDateTime(at)}</span>
            </div>
          ))}
        </div>
      ) : (
        <ol className="space-y-3 text-sm">
          {history.map((h) => {
            const who = [h.actorName, h.actorRole ? ROLE[h.actorRole] ?? h.actorRole : null].filter(Boolean).join(', ');
            const extra = [
              h.reason, h.cashWith ? CASH[h.cashWith] : null,
              h.goodsReturned === false ? 'goods were still with the rider' : h.goodsReturned ? 'goods were back' : null,
              h.approvedByName ? `approved by ${h.approvedByName}` : null,
            ].filter(Boolean).join(' · ');
            return (
              <li key={h.id} className="flex gap-2">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary-500" />
                <div>
                  <span className="font-medium">
                    {h.fromStatus ? `${formatOrderStatus(h.fromStatus as OrderStatus)} → ${formatOrderStatus(h.toStatus as OrderStatus)}` : 'Placed'}
                  </span>
                  <span className="text-gray-500"> · {formatDateTime(h.createdAt)}{who ? ` · ${who}` : ''}</span>
                  {extra && <p className="text-gray-600">{extra}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
};
