import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BellRing, VolumeX, WifiOff } from 'lucide-react';
import { useAuthContext } from '@/context/AuthContext';
import { useCityContext } from '@/context/CityContext';
import { useNotifications } from '@/context/NotificationContext';
import { OrderAlarm, type PendingOrder } from '@/lib/orderAlarm';
import { getSoundState, ringAlarm, setSoundEnabled, startAlarmSound, subscribeSound, testSound } from '@/lib/alarmSound';
import { showOrderNotice } from '@/lib/desktopNotice';
import { requestOpenOrder } from '@/lib/openOrderRequest';
import { hasPermission } from '@/lib/permissions';
import { markOrdersSeen } from '@/lib/seenOrders';
import { fetchPendingOrders, pingServer } from '@/services/pendingOrders.service';
import { offSocketEvent, onNewOrder, onOrderCancelled, onOrderStatusUpdated } from '@/services/socket';

const NUMBERS_SHOWN = 5;

/** English and Urdu side by side: the packing staff read one or the other. */
const Both: React.FC<{ en: string; ur: string }> = ({ en, ur }) => (
  <>
    {en} <span lang="ur" dir="rtl" className="mx-1">{ur}</span>
  </>
);

const BarButton: React.FC<{ onClick: () => void; solid?: boolean; children: React.ReactNode }> = ({ onClick, solid, children }) => (
  <button
    type="button"
    onClick={onClick}
    className={`rounded-lg border-2 border-white px-3 py-1.5 text-sm font-bold ${
      solid ? 'bg-white text-gray-900 hover:bg-gray-100' : 'text-white hover:bg-white/20'
    }`}
  >
    {children}
  </button>
);

const Bar: React.FC<{
  colour: string;
  icon: React.ReactNode;
  urgent?: boolean;
  text: React.ReactNode;
  children?: React.ReactNode;
}> = ({ colour, icon, urgent, text, children }) => (
  <div
    role={urgent ? 'alert' : 'status'}
    className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-white shadow-lg ${colour}`}
  >
    <span className="shrink-0" aria-hidden="true">{icon}</span>
    <div className="min-w-0 flex-1 font-semibold">{text}</div>
    {children && <div className="flex flex-wrap gap-2">{children}</div>}
  </div>
);

/**
 * Rings for new orders and shows the bars at the bottom of every page: orders
 * waiting to be looked at, "not connected", and "the sound is off / blocked".
 * What rings and when: lib/orderAlarm.ts.
 */
export const NewOrderAlarm: React.FC = () => {
  const { user, isAuthenticated } = useAuthContext();
  if (!isAuthenticated || !user) return null;
  // Another role = another alarm: nothing of the old one may stay.
  const seesOrders = hasPermission(user.permissions, 'orders.view');
  return <AlarmBars key={`${user.id}-${seesOrders}`} seesOrders={seesOrders} />;
};

const AlarmBars: React.FC<{ seesOrders: boolean }> = ({ seesOrders }) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { selectedCityId } = useCityContext();
  const { isSocketConnected } = useNotifications();
  const sound = useSyncExternalStore(subscribeSound, getSoundState);
  const [browserOffline, setBrowserOffline] = useState(() => navigator.onLine === false);

  const openOrder = (order: PendingOrder) => {
    requestOpenOrder(order.id);
    navigate('/admin/orders');
  };
  const openOrderRef = useRef(openOrder);
  openOrderRef.current = openOrder;

  const [alarm] = useState(
    () =>
      new OrderAlarm({
        fetchPending: seesOrders ? fetchPendingOrders : pingServer,
        ring: () => void ringAlarm(),
        onNewOrders: (orders) => showOrderNotice(orders, (o) => openOrderRef.current(o)),
        onListChanged: () => {
          queryClient.invalidateQueries({ queryKey: ['orders'] });
          queryClient.invalidateQueries({ queryKey: ['restaurant-orders'] });
          queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
        },
      })
  );
  const { ringing, pendingTotal, failures } = useSyncExternalStore(alarm.subscribe, alarm.getState);

  useEffect(() => startAlarmSound(), []);

  // A super admin rings for the city chosen at the top (or for all of them).
  useEffect(() => {
    alarm.start();
    return () => alarm.stop();
  }, [alarm, selectedCityId]);

  useEffect(() => {
    const arrived = (data: { orderId?: string; orderNumber?: string; isUrgent?: boolean }) => {
      if (!data?.orderId) return void alarm.refresh();
      alarm.orderArrived({
        id: data.orderId,
        orderNumber: data.orderNumber ?? '',
        placedAt: new Date().toISOString(),
        isUrgent: data.isUrgent === true,
      });
    };
    const refresh = () => void alarm.refresh();
    const onOnline = () => {
      setBrowserOffline(false);
      refresh();
    };
    const onOffline = () => {
      setBrowserOffline(true);
      refresh();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    if (seesOrders) {
      onNewOrder(arrived);
      onOrderStatusUpdated(refresh);
      onOrderCancelled(refresh);
    }
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      offSocketEvent('order:new', arrived);
      offSocketEvent('order:status_updated', refresh);
      offSocketEvent('order:cancelled', refresh);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [alarm, seesOrders]);

  // The live connection came back: orders may have come in between. It broke
  // off: find out now whether the server is gone altogether.
  const wasConnected = useRef(isSocketConnected);
  useEffect(() => {
    if (wasConnected.current === isSocketConnected) return;
    wasConnected.current = isSocketConnected;
    void alarm.refresh();
  }, [alarm, isSocketConnected]);

  // The number of pending orders in the tab's title.
  useEffect(() => {
    if (pendingTotal === 0) return undefined;
    const title = document.title;
    document.title = `(${pendingTotal}) ${ringing.length > 0 ? 'New order! ' : ''}${title}`;
    return () => {
      document.title = title;
    };
  }, [pendingTotal, ringing.length]);

  // After two failed readings the socket cannot be alive either (it only
  // notices a dead line after about 85 s).
  const disconnected = browserOffline || failures >= 2 || (failures > 0 && !isSocketConnected);
  const soundWarning = !seesOrders ? null : !sound.enabled ? 'off' : sound.status === 'blocked' ? 'blocked' : null;
  // Their height, for the page and for open dialogs (ui/Modal.tsx): both end
  // above the bars, so no button is ever hidden behind one.
  const barsRef = useRef<HTMLDivElement>(null);
  const anyBar = disconnected || ringing.length > 0 || soundWarning !== null;
  useEffect(() => {
    const el = barsRef.current;
    if (!anyBar || !el) return undefined;
    const root = document.documentElement;
    const measure = () => root.style.setProperty('--order-bars', `${el.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--order-bars');
    };
  }, [anyBar]);

  if (!anyBar) return null;

  const numbers = ringing.slice(0, NUMBERS_SHOWN).map((o) => `${o.isUrgent ? '⚡' : ''}#${o.orderNumber}`).join(', ');
  const more = ringing.length - NUMBERS_SHOWN;
  const turnSoundOn = () => {
    setSoundEnabled(true);
    void testSound();
  };

  return (
    <>
      <div aria-hidden="true" style={{ height: 'var(--order-bars, 0px)' }} />
      <div ref={barsRef} className="fixed inset-x-0 bottom-0 z-[60]">
        {disconnected && (
          <Bar
            urgent
            colour="bg-red-700"
            icon={<WifiOff className="h-6 w-6" />}
            text={
              <Both
                en="Not connected, trying again. New orders may not show."
                ur="رابطہ نہیں ہے، دوبارہ کوشش ہو رہی ہے۔ ہو سکتا ہے نئے آرڈر نظر نہ آئیں۔"
              />
            }
          />
        )}
        {ringing.length > 0 && (
          <Bar
            urgent
            colour="bg-green-700"
            icon={<BellRing className="h-7 w-7 animate-bounce" />}
            text={
              <>
                <p className="text-lg leading-tight">
                  {ringing.length === 1 ? (
                    <Both en="New order" ur="نیا آرڈر آیا ہے" />
                  ) : (
                    <Both en={`${ringing.length} new orders`} ur={`${ringing.length} نئے آرڈر آئے ہیں`} />
                  )}
                </p>
                <p className="text-sm font-normal">{numbers}{more > 0 ? ` +${more}` : ''}</p>
              </>
            }
          >
            <BarButton solid onClick={() => openOrder(ringing[0])}>
              <Both en="Open order" ur="آرڈر کھولیں" />
            </BarButton>
            <BarButton onClick={() => markOrdersSeen(ringing.map((o) => o.id))}>
              <Both en="I've seen it" ur="دیکھ لیا" />
            </BarButton>
          </Bar>
        )}
        {soundWarning && (
          <Bar
            colour="bg-amber-700"
            icon={<VolumeX className="h-6 w-6" />}
            text={
              soundWarning === 'off' ? (
                <Both en="Order sound is OFF on this computer." ur="اس کمپیوٹر پر آرڈر کی آواز بند ہے۔" />
              ) : (
                <Both en="The browser is blocking the order sound." ur="براؤزر نے آرڈر کی آواز روک رکھی ہے۔" />
              )
            }
          >
            <BarButton solid onClick={turnSoundOn}>
              <Both en="Turn on sound" ur="آواز چلائیں" />
            </BarButton>
            <BarButton onClick={() => void testSound()}>
              <Both en="Test" ur="آزمائیں" />
            </BarButton>
          </Bar>
        )}
      </div>
    </>
  );
};
