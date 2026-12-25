import type { PendingOrder } from '@/lib/orderAlarm';

/**
 * Pop-ups of the computer itself (Notification API), for when the panel is
 * behind another window. The browser is asked only from a button press.
 * They carry the order number only: a pop-up can be read by anyone passing.
 */
export type DesktopNoticeState = 'unsupported' | 'default' | 'granted' | 'denied';

export const desktopNoticeState = (): DesktopNoticeState =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;

export async function allowDesktopNotices(): Promise<DesktopNoticeState> {
  if (desktopNoticeState() === 'default') await Notification.requestPermission();
  return desktopNoticeState();
}

/** One pop-up per order; several at once (after an outage) become one. */
export function showOrderNotice(orders: PendingOrder[], onOpen: (order: PendingOrder) => void): void {
  if (desktopNoticeState() !== 'granted' || orders.length === 0) return;
  // The bar is in front of someone already.
  if (document.visibilityState === 'visible' && document.hasFocus()) return;
  const [first] = orders;
  try {
    const notice =
      orders.length === 1
        ? new Notification(`${first.isUrgent ? '⚡ Urgent order' : 'New order'} #${first.orderNumber}`, {
            body: 'Click to open it.',
            tag: `order-${first.id}`, // the same order from two tabs shows once
            requireInteraction: true,
          })
        : new Notification(`${orders.length} new orders`, {
            body: orders.slice(0, 5).map((o) => `#${o.orderNumber}`).join(', '),
            tag: 'orders-several',
            requireInteraction: true,
          });
    notice.onclick = () => {
      window.focus();
      onOpen(first);
      notice.close();
    };
  } catch {
    /* some mobile browsers only allow these from a service worker */
  }
}
