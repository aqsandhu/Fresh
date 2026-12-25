/** Reason codes → what the customer reads (never an accusation). */
export const STATUS_REASONS: Record<string, string> = {
  customer_asked: 'You asked us to cancel it',
  placed_by_mistake: 'The order was placed by mistake',
  duplicate: 'The same order was placed twice',
  out_of_stock: 'An item is out of stock',
  unreachable: 'We could not reach you by phone',
  refused_at_door: 'The order was not accepted at the door',
  not_genuine: 'We could not confirm the order',
  picked_up_at_shop: 'Collected from the shop',
  office_delivery: 'Delivered by the office',
  wrong_click: 'Correction by the office',
  not_delivered: 'The order had not reached you yet',
  other: '',
};
