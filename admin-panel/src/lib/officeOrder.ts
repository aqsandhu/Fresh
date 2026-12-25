// Orders the office types in for a customer / restaurant: one press = one order,
// also on a weak connection (lib/placeOrderOnce.ts + backend utils/orderCheckout.ts).
import { api } from '@/services/api';
import type { ApiResponse } from '@/types';
import { placeOrderOnce, type CheckoutOrder, type CheckoutReply } from '@/lib/placeOrderOnce';

export interface OfficeOrderRow {
  id: string;
  orderNumber?: string;
  status?: string;
  totalAmount?: number | string;
  alreadyPlaced?: boolean;
  contentTag?: string | null;
}

export type OfficeOrderResult<T extends OfficeOrderRow = OfficeOrderRow> = T & { outcome: 'placed' | 'repeat' | 'previous' };

// The API client turns the answer's keys into camelCase.
const toOrder = (o: OfficeOrderRow): CheckoutOrder => ({ id: o.id, order_number: o.orderNumber, status: o.status, total_amount: o.totalAmount });

const askPlaceAnother = async (previous: CheckoutOrder) =>
  window.confirm(
    `Your earlier order #${previous.order_number ?? ''} (Rs. ${previous.total_amount ?? '?'}) did go through.\n\n` +
      'OK = place this order as well.\nCancel = keep only the earlier one.'
  );

export async function placeOfficeOrder<T extends OfficeOrderRow>(
  scope: 'office-whatsapp' | 'office-restaurant',
  url: string,
  data: object
): Promise<OfficeOrderResult<T>> {
  let row: T | undefined;
  const { order, outcome } = await placeOrderOnce({
    // Read at each call: opening localStorage itself can throw (blocked cookies).
    storage: {
      getItem: (key) => window.localStorage.getItem(key),
      setItem: (key, value) => window.localStorage.setItem(key, value),
      removeItem: (key) => window.localStorage.removeItem(key),
    },
    scope,
    content: data,
    send: async (ref): Promise<CheckoutReply> => {
      const res = await api.post<ApiResponse<T>>(url, { ...data, ...ref }, { quiet: true });
      if (!res.data) throw Object.assign(new Error(res.message || 'Empty API response'), { status: 500 });
      row = res.data;
      return { order: toOrder(row), already_placed: row.alreadyPlaced, content_tag: row.contentTag };
    },
    lookup: async (id) => {
      const res = await api.get<ApiResponse<{ order: OfficeOrderRow | null; contentTag?: string | null }>>(
        `${url}/checkout/${id}`, undefined, { quiet: true, timeout: 8000 }
      );
      return res.data?.order ? { order: toOrder(res.data.order), already_placed: true, content_tag: res.data.contentTag } : null;
    },
    confirmAnother: askPlaceAnother,
  });
  const known = { id: order.id, orderNumber: order.order_number ?? undefined, status: order.status ?? undefined, totalAmount: order.total_amount ?? undefined };
  return { ...(row?.id === order.id ? row : (known as T)), outcome };
}
