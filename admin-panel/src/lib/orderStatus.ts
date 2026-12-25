import type { Order, OrderStatus } from '@/types';

/**
 * Where the office may move an order directly — the same map the server
 * enforces (backend utils/orderStatus.ts OFFICE_ORDER_MOVES; a test compares
 * them). Steps may be skipped; the first entry is the natural next step.
 */
export const NEXT_ORDER_STATUSES: Record<string, OrderStatus[]> = {
  pending: ['confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery', 'delivered', 'cancelled'],
  confirmed: ['preparing', 'ready_for_pickup', 'out_for_delivery', 'delivered', 'cancelled'],
  preparing: ['ready_for_pickup', 'out_for_delivery', 'delivered', 'confirmed', 'cancelled'],
  ready_for_pickup: ['out_for_delivery', 'delivered', 'preparing', 'confirmed', 'cancelled'],
  out_for_delivery: ['delivered', 'ready_for_pickup', 'cancelled'],
  delivered: ['ready_for_pickup'],
  cancelled: [],
};

const FLOW: OrderStatus[] = ['pending', 'confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery', 'delivered'];
const rank = (s: string): number => FLOW.indexOf(s as OrderStatus);
export const neverSentOut = (from: string): boolean => rank(from) >= 0 && rank(from) < rank('out_for_delivery');

/** Reasons to pick from (codes: backend utils/orderStatusReasons.ts). English for the record, Urdu for the person choosing. */
export interface StatusReason { code: string; label: string }
const R: Record<string, StatusReason> = {
  customer_asked: { code: 'customer_asked', label: 'Customer called to cancel · گاہک نے کینسل کروایا' },
  placed_by_mistake: { code: 'placed_by_mistake', label: 'Ordered by mistake · غلطی سے آرڈر ہوا' },
  duplicate: { code: 'duplicate', label: 'Same order twice · ایک ہی آرڈر دو بار' },
  out_of_stock: { code: 'out_of_stock', label: 'Item out of stock · چیز ختم ہے' },
  unreachable: { code: 'unreachable', label: 'Customer not reachable · گاہک سے رابطہ نہیں ہوا' },
  refused_at_door: { code: 'refused_at_door', label: 'Refused at the door · گاہک نے لینے سے انکار کیا' },
  not_genuine: { code: 'not_genuine', label: 'Order not genuine · آرڈر اصلی نہیں' },
  picked_up_at_shop: { code: 'picked_up_at_shop', label: 'Customer collected it · گاہک خود لے گیا' },
  office_delivery: { code: 'office_delivery', label: 'Office delivered it · دفتر نے خود پہنچایا' },
  wrong_click: { code: 'wrong_click', label: 'Wrong status by mistake · غلطی سے غلط اسٹیٹس لگا' },
  not_delivered: { code: 'not_delivered', label: 'Order never reached the customer · آرڈر گاہک تک پہنچا ہی نہیں' },
  other: { code: 'other', label: 'Other (write it) · کوئی اور وجہ (لکھیں)' },
};
const pick = (...codes: string[]): StatusReason[] => codes.map((c) => R[c]);

export interface MoveNeeds {
  /** Reasons to choose from; empty = no reason asked. */
  reasons: StatusReason[];
  /** Choose the rider who takes it (or write who does). */
  rider: boolean;
  /** The rider has the goods: are they back? */
  goods: 'ask' | 'must_be_back' | null;
  /** Nothing to fill in: the list in the table may apply it at once. */
  direct: boolean;
}

/** What a move asks for — the same questions the server insists on. */
export function moveNeeds(order: Pick<Order, 'status' | 'riderId' | 'ocpId'>, to: OrderStatus): MoveNeeds {
  const from = order.status;
  const carried = from === 'out_for_delivery' && Boolean(order.riderId) && to !== 'delivered';
  const rider = to === 'out_for_delivery' && !order.riderId && !order.ocpId;
  let reasons: StatusReason[] = [];
  if (to === 'cancelled') {
    reasons = pick('customer_asked', 'placed_by_mistake', 'duplicate', 'out_of_stock', 'unreachable',
      ...(from === 'out_for_delivery' ? ['refused_at_door'] : []), 'not_genuine', 'other');
  } else if (from === 'delivered') reasons = pick('not_delivered', 'wrong_click', 'other');
  else if (to === 'delivered' && neverSentOut(from)) reasons = pick('picked_up_at_shop', 'office_delivery', 'other');
  else if (from === 'out_for_delivery' && to === 'ready_for_pickup') reasons = pick('unreachable', 'refused_at_door', 'wrong_click', 'other');
  else if (rank(to) >= 0 && rank(from) > rank(to)) reasons = pick('wrong_click', 'other');
  const goods = carried ? (to === 'cancelled' ? 'ask' : 'must_be_back') : null;
  // Delivered always shows whose cash it becomes before it is booked.
  return { reasons, rider, goods, direct: reasons.length === 0 && !rider && !goods && to !== 'delivered' };
}

/** "Rs X will be counted with …" — shown before an order is marked delivered. */
export function cashHolder(order: Pick<Order, 'riderId' | 'riderName' | 'ocpId' | 'ocpName' | 'paymentStatus'>): string | null {
  if (order.paymentStatus === 'completed') return null;
  if (order.ocpId) return order.ocpName || 'the collection point';
  return order.riderId ? `rider ${order.riderName || ''}`.trim() : 'you';
}
