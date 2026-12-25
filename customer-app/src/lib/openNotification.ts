import { navigateRoot, openOrder } from '@/navigation/navigationUtils';

type Payload = {
  orderId?: unknown;
  order_id?: unknown;
  actionUrl?: unknown;
  screen?: unknown;
  data?: unknown;
};

/**
 * Open the page a notification is about: a tap on the phone's own message, on
 * a row in the bell, or in the notifications page. Returns false when it leads
 * nowhere (plain news), so the caller can leave the customer where they are.
 */
export function openNotification(notification: Payload): boolean {
  const extra = (notification.data && typeof notification.data === 'object' ? notification.data : {}) as Payload;
  const screen = String(notification.screen ?? extra.screen ?? '');
  const url = String(notification.actionUrl ?? extra.actionUrl ?? '');
  const orderId = notification.orderId ?? notification.order_id ?? extra.orderId ?? extra.order_id;

  if (screen === 'complaints' || url === '/support') {
    navigateRoot('Main', { screen: 'Orders', params: { screen: 'MyComplaints', initial: false } });
    return true;
  }
  if (orderId) {
    openOrder(String(orderId));
    return true;
  }
  if (screen === 'cart' || url === '/cart' || url === '/checkout') {
    navigateRoot('Main', { screen: 'Cart' });
    return true;
  }
  return false;
}
