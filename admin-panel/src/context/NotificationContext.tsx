import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Bell } from 'lucide-react';
import { useAuthContext } from '@/context/AuthContext';
import {
  disconnectSocket,
  onNewOrder,
  onOrderCancelled,
  onOrderStatusUpdated,
  onSocketEvent,
  offSocketEvent,
  playNotificationSound,
} from '@/services/socket';
import { startLiveConnection } from '@/lib/liveConnection';
import { hasPermission } from '@/lib/permissions';

export interface AdminNotification {
  id: string;
  type:
    | 'order:new'
    | 'order:status_updated'
    | 'order:cancelled'
    | 'complaint:new'
    | 'review:new'
    | 'rider:application'
    | 'restaurant:application'
    | 'ocp:shortage'
    | 'rider:task_failed'
    | 'rider:sync_issue'
    | 'rider:arrived'
    | 'rider:cash_hand_in'
    | 'rider:location_lost'
    | 'rider:password_request'
    | 'reconciliation:alert'
    | 'job:failed';
  title: string;
  message: string;
  orderId?: string;
  orderNumber?: string;
  /** Optional in-app route to open when the notification is clicked. */
  link?: string;
  read: boolean;
  createdAt: string;
}

interface NotificationContextValue {
  notifications: AdminNotification[];
  unreadCount: number;
  newOrderCount: number;
  isSocketConnected: boolean;
  flashingOrderIds: Set<string>;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  clearNewOrderAlerts: () => void;
}

const STORAGE_KEY = 'freshbazar-admin-notifications';
const MAX_ITEMS = 50;

const NotificationContext = createContext<NotificationContextValue | undefined>(undefined);

function loadStored(): AdminNotification[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persist(items: AdminNotification[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_ITEMS)));
}

function makeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function buildNotification(
  type: AdminNotification['type'],
  data: Record<string, unknown>,
  fallbackTitle: string,
  fallbackMessage: string
): AdminNotification {
  return {
    id: makeId(),
    type,
    title: String(data.title || fallbackTitle),
    message: String(data.message || fallbackMessage),
    orderId: data.orderId ? String(data.orderId) : undefined,
    orderNumber: data.orderNumber ? String(data.orderNumber) : undefined,
    link: data.link ? String(data.link) : undefined,
    read: false,
    createdAt: new Date().toISOString(),
  };
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, user } = useAuthContext();
  // The server sends order events to every admin of the city; a role without
  // orders.view gets no order notices. A ref: a role change must not reconnect.
  const seesOrders = useRef(false);
  seesOrders.current = hasPermission(user?.permissions, 'orders.view');
  const receivesCash = useRef(false);
  receivesCash.current = hasPermission(user?.permissions, 'finance.rider_cash.receive');
  const queryClient = useQueryClient();
  const [notifications, setNotifications] = useState<AdminNotification[]>(() => loadStored());
  const [isSocketConnected, setIsSocketConnected] = useState(false);
  const [flashingOrderIds, setFlashingOrderIds] = useState<Set<string>>(new Set());
  const [newOrderCount, setNewOrderCount] = useState(0);
  const flashTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // Tracks an authenticated→logged-out transition (see the effect below).
  const wasAuthenticated = useRef(false);

  const flashOrder = useCallback((orderId?: string, durationMs = 5000) => {
    if (!orderId) return;
    setFlashingOrderIds((prev) => new Set(prev).add(orderId));
    const existing = flashTimersRef.current.get(orderId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      setFlashingOrderIds((prev) => {
        const next = new Set(prev);
        next.delete(orderId);
        return next;
      });
      flashTimersRef.current.delete(orderId);
    }, durationMs);
    flashTimersRef.current.set(orderId, timer);
  }, []);

  const pushNotification = useCallback((item: AdminNotification) => {
    setNotifications((prev) => {
      const next = [item, ...prev].slice(0, MAX_ITEMS);
      persist(next);
      return next;
    });
  }, []);

  const markAsRead = useCallback((id: string) => {
    setNotifications((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      persist(next);
      return next;
    });
  }, []);

  const markAllAsRead = useCallback(() => {
    setNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, read: true }));
      persist(next);
      return next;
    });
    setNewOrderCount(0);
  }, []);

  const clearNewOrderAlerts = useCallback(() => {
    setNewOrderCount(0);
    setNotifications((prev) => {
      const next = prev.map((n) =>
        n.type === 'order:new' && !n.read ? { ...n, read: true } : n
      );
      persist(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!isAuthenticated) {
      disconnectSocket();
      setIsSocketConnected(false);
      // Logout hygiene: drop the in-memory list and the persisted copy so the
      // next login on this machine doesn't see the previous admin's alerts.
      // Only on an authenticated→logged-out TRANSITION — isAuthenticated is
      // also false on initial mount while the session is being restored, and
      // wiping then would break persistence across reloads.
      if (wasAuthenticated.current) {
        wasAuthenticated.current = false;
        setNotifications([]);
        setNewOrderCount(0);
        localStorage.removeItem(STORAGE_KEY);
      }
      return;
    }
    wasAuthenticated.current = true;

    let stopConnection: (() => void) | undefined;
    // Snapshot the Map itself (created once by useRef) so the cleanup below
    // clears exactly the timers this effect run knew about — reading
    // flashTimersRef.current inside the cleanup races the ref's later value.
    const flashTimers = flashTimersRef.current;

    const handleNewOrder = (data: Record<string, unknown>) => {
      if (!seesOrders.current) return;
      const isUrgent = data.isUrgent === true;
      const item = buildNotification(
        'order:new',
        data,
        isUrgent ? 'Urgent order placed' : 'New order',
        data.orderNumber ? `New order #${data.orderNumber} received` : 'A new order was received'
      );
      // No sound here: NewOrderAlarm rings, and goes on until someone looks.
      pushNotification(item);
      if (isUrgent) {
        // Prominent, longer urgent alert.
        toast(
          (data.orderNumber
            ? `⚡ Urgent order #${data.orderNumber} is Placed`
            : '⚡ Urgent order is Placed'),
          {
            icon: '⚡',
            duration: 9000,
            style: { background: '#b45309', color: '#fff', fontWeight: 700 },
          }
        );
      } else {
        toast.success(item.message, {
          icon: <Bell className="w-4 h-4 text-green-500" />,
          duration: 5000,
        });
      }
      setNewOrderCount((c) => c + 1);
      flashOrder(item.orderId, 5000);
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['restaurant-orders'] });
      queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
    };

    const handleStatusUpdated = (data: Record<string, unknown>) => {
      if (!seesOrders.current) return;
      const item = buildNotification(
        'order:status_updated',
        data,
        'Order updated',
        data.orderNumber ? `Order #${data.orderNumber} status updated` : 'An order status was updated'
      );
      pushNotification(item);
      flashOrder(item.orderId, 3000);
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['restaurant-orders'] });
      queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
    };

    const handleOrderCancelled = (data: Record<string, unknown>) => {
      if (!seesOrders.current) return;
      const item = buildNotification(
        'order:cancelled',
        data,
        'Order cancelled',
        data.orderNumber ? `Order #${data.orderNumber} was cancelled` : 'An order was cancelled'
      );
      pushNotification(item);
      toast.error(item.message, { duration: 5000 });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['restaurant-orders'] });
      queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
    };

    const handleComplaint = (data: Record<string, unknown>) => {
      const item = buildNotification('complaint:new', { ...data, link: '/admin/complaints' }, 'New complaint', 'A new complaint was filed');
      pushNotification(item);
      playNotificationSound();
      toast(item.message, { icon: <Bell className="w-4 h-4 text-amber-500" />, duration: 5000 });
      queryClient.invalidateQueries({ queryKey: ['admin-complaints'] });
    };

    const handleReview = (data: Record<string, unknown>) => {
      const item = buildNotification('review:new', { ...data, link: '/admin/reviews' }, 'New review', 'A new review was submitted');
      pushNotification(item);
      toast(item.message, { icon: <Bell className="w-4 h-4 text-yellow-500" />, duration: 4000 });
      queryClient.invalidateQueries({ queryKey: ['admin-reviews'] });
    };

    const handleRiderApplication = (data: Record<string, unknown>) => {
      const item = buildNotification('rider:application', { ...data, link: '/admin/riders-hub' }, 'New rider application', 'A new rider application was received');
      pushNotification(item);
      playNotificationSound();
      toast(item.message, { icon: <Bell className="w-4 h-4 text-blue-500" />, duration: 6000 });
      queryClient.invalidateQueries({ queryKey: ['rider-applications'] });
      queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
    };

    const handleRestaurantApplication = (data: Record<string, unknown>) => {
      const name = typeof data?.businessName === 'string' ? data.businessName : 'A restaurant';
      const item = buildNotification('restaurant:application', { ...data, link: '/admin/restaurants' }, 'New restaurant request', `${name} requested to join`);
      pushNotification(item);
      playNotificationSound();
      toast(item.message, { icon: <Bell className="w-4 h-4 text-amber-500" />, duration: 6000 });
      queryClient.invalidateQueries({ queryKey: ['restaurants'] });
      queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
    };

    // Owner watchdog found something (sent to super admins only).
    const handleReconciliationAlert = (data: Record<string, unknown>) => {
      const count = Number(data.anomalyCount) || 0;
      const item = buildNotification(
        'reconciliation:alert',
        { ...data, link: '/admin/owner-checks' },
        'Owner checks: please review',
        `${count} issue(s) found in the stock & cash check`
      );
      pushNotification(item);
      playNotificationSound();
      toast(item.message, { icon: <Bell className="w-4 h-4 text-red-500" />, duration: 8000 });
      queryClient.invalidateQueries({ queryKey: ['owner-watchdog'] });
    };

    // A background job (the daily books check, reminders) failed — the owner
    // must know the checks are not running (super admins only).
    const handleJobFailed = (data: Record<string, unknown>) => {
      const item = buildNotification(
        'job:failed',
        { ...data, link: '/admin/owner-checks' },
        `${String(data.label || 'A background job')} did not run`,
        String(data.message || 'It will try again on its next run.')
      );
      pushNotification(item);
      playNotificationSound();
      toast.error(item.title, { duration: 10000 });
    };

    const handleOcpShortage = (data: Record<string, unknown>) => {
      const item = buildNotification(
        'ocp:shortage',
        { ...data, link: '/admin/ocp' },
        'OCP stock shortage',
        data.productName ? `${data.productName} is short at an OCP` : 'An OCP stock shortage was recorded'
      );
      pushNotification(item);
      playNotificationSound();
      toast.error(item.message, { duration: 7000 });
      queryClient.invalidateQueries({ queryKey: ['ocp-shortages'] });
      queryClient.invalidateQueries({ queryKey: ['ocps'] });
      queryClient.invalidateQueries({ queryKey: ['ocp-settlements'] });
    };

    // A rider could not complete a task (customer unreachable, refused, wrong
    // address…). The order stays out for delivery until the office acts —
    // reassign it or return it to the store from the order detail.
    const handleRiderTaskFailed = (data: Record<string, unknown>) => {
      const isAtta = !data.orderId && !!data.attaRequestId;
      const ref = data.orderNumber ? `#${data.orderNumber}` : '';
      const item = buildNotification(
        'rider:task_failed',
        {
          ...data,
          title: 'Rider reported a problem',
          message: `${data.riderName || 'A rider'} could not complete ${ref}${data.notes ? ` — ${data.notes}` : ''}`,
          link: isAtta ? '/admin/atta-requests' : `/admin/orders${data.orderNumber ? `?search=${encodeURIComponent(String(data.orderNumber))}` : ''}`,
        },
        'Rider reported a problem',
        'A rider could not complete a delivery'
      );
      pushNotification(item);
      playNotificationSound();
      toast.error(item.message, { duration: 10000 });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['riders'] });
      queryClient.invalidateQueries({ queryKey: ['atta-requests'] });
    };

    // An entry saved on the rider's phone (a delivery with its cash, a pickup…)
    // was refused — the order was cancelled, reassigned or closed meanwhile.
    // Someone has to settle the goods / cash with the rider.
    const handleRiderSyncIssue = (data: Record<string, unknown>) => {
      const isAtta = !data.orderId && !!data.attaRequestId;
      const item = buildNotification(
        'rider:sync_issue',
        {
          ...data,
          link: isAtta ? '/admin/atta-requests' : `/admin/orders${data.orderNumber ? `?search=${encodeURIComponent(String(data.orderNumber))}` : ''}`,
        },
        "Rider's entry was not recorded",
        "A rider's delivery entry was refused — please check with the rider"
      );
      pushNotification(item);
      playNotificationSound();
      toast.error(item.message, { duration: 12000 });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['atta-requests'] });
    };

    // A rider switched location off (or narrowed the permission) while he still
    // has orders: his app took him off duty and nobody can follow them now.
    const handleRiderLocationLost = (data: Record<string, unknown>) => {
      const item = buildNotification(
        'rider:location_lost',
        { ...data, link: '/admin/riders' },
        'Rider cannot be followed',
        'A rider with orders in hand turned location off'
      );
      pushNotification(item);
      playNotificationSound();
      toast.error(item.message, { duration: 12000 });
      queryClient.invalidateQueries({ queryKey: ['riders'] });
    };

    // A rider forgot the password and asked the office from the sign-in screen.
    const handleRiderPasswordRequest = (data: Record<string, unknown>) => {
      const item = buildNotification(
        'rider:password_request',
        { ...data, link: '/admin/riders' },
        'Rider needs a new password',
        'A rider forgot the password'
      );
      pushNotification(item);
      playNotificationSound();
      toast(item.message, { duration: 12000 });
      queryClient.invalidateQueries({ queryKey: ['riders'] });
    };

    // Restaurant orders have no customer app account — the office calls them.
    const handleRiderArrived = (data: Record<string, unknown>) => {
      const item = buildNotification(
        'rider:arrived',
        { ...data, link: `/admin/orders${data.orderNumber ? `?search=${encodeURIComponent(String(data.orderNumber))}` : ''}` },
        'Rider at the door',
        'A rider has arrived at a restaurant'
      );
      pushNotification(item);
      toast(item.message, { icon: <Bell className="w-4 h-4 text-green-600" />, duration: 6000 });
    };

    // A rider says he handed cash in — someone who may receive it has to count it.
    const refreshRiderCash = () => {
      for (const key of ['rider-cash-waiting', 'rider-cash', 'rider-stats', 'badge-counts']) queryClient.invalidateQueries({ queryKey: [key] });
    };
    const handleCashHandIn = (data: Record<string, unknown>) => {
      if (!receivesCash.current) return;
      const item = buildNotification(
        'rider:cash_hand_in',
        { ...data, link: '/admin/riders-hub' },
        'Rider handed in cash',
        'A rider says he handed in cash — count it and confirm'
      );
      pushNotification(item);
      playNotificationSound();
      toast(`${item.message} — count it and confirm`, { icon: <Bell className="w-4 h-4 text-amber-500" />, duration: 10000 });
      refreshRiderCash();
    };

    let wasConnected = false;
    const handleConnection = (connected: boolean) => {
      setIsSocketConnected(connected);
      // Back after an outage: whatever happened meanwhile sent no event here.
      if (connected && wasConnected) {
        queryClient.invalidateQueries({ queryKey: ['orders'] });
        queryClient.invalidateQueries({ queryKey: ['restaurant-orders'] });
        queryClient.invalidateQueries({ queryKey: ['badge-counts'] });
        queryClient.invalidateQueries({ queryKey: ['rider-cash-waiting'] });
      }
      wasConnected = wasConnected || connected;
    };

    const setup = () => {
      onNewOrder(handleNewOrder);
      onOrderStatusUpdated(handleStatusUpdated);
      onOrderCancelled(handleOrderCancelled);
      onSocketEvent('complaint:new', handleComplaint);
      onSocketEvent('review:new', handleReview);
      onSocketEvent('rider:application', handleRiderApplication);
      onSocketEvent('restaurant:application', handleRestaurantApplication);
      onSocketEvent('ocp:shortage', handleOcpShortage);
      onSocketEvent('rider:task_failed', handleRiderTaskFailed);
      onSocketEvent('rider:sync_issue', handleRiderSyncIssue);
      onSocketEvent('rider:arrived', handleRiderArrived);
      onSocketEvent('rider:cash_hand_in', handleCashHandIn);
      onSocketEvent('rider:cash_hand_in_closed', refreshRiderCash);
      onSocketEvent('rider:location_lost', handleRiderLocationLost);
      onSocketEvent('rider:password_request', handleRiderPasswordRequest);
      onSocketEvent('reconciliation:alert', handleReconciliationAlert);
      onSocketEvent('job:failed', handleJobFailed);

      // Last: the listeners above must not depend on the first token call.
      stopConnection = startLiveConnection(handleConnection);
    };

    setup();

    return () => {
      offSocketEvent('order:new', handleNewOrder);
      offSocketEvent('order:status_updated', handleStatusUpdated);
      offSocketEvent('order:cancelled', handleOrderCancelled);
      offSocketEvent('complaint:new', handleComplaint);
      offSocketEvent('review:new', handleReview);
      offSocketEvent('rider:application', handleRiderApplication);
      offSocketEvent('restaurant:application', handleRestaurantApplication);
      offSocketEvent('ocp:shortage', handleOcpShortage);
      offSocketEvent('rider:task_failed', handleRiderTaskFailed);
      offSocketEvent('rider:sync_issue', handleRiderSyncIssue);
      offSocketEvent('rider:password_request', handleRiderPasswordRequest);
      offSocketEvent('rider:arrived', handleRiderArrived);
      offSocketEvent('rider:cash_hand_in', handleCashHandIn);
      offSocketEvent('rider:cash_hand_in_closed', refreshRiderCash);
      offSocketEvent('rider:location_lost', handleRiderLocationLost);
      offSocketEvent('reconciliation:alert', handleReconciliationAlert);
      offSocketEvent('job:failed', handleJobFailed);
      flashTimers.forEach((t) => clearTimeout(t));
      flashTimers.clear();
      stopConnection?.();
    };
  }, [isAuthenticated, pushNotification, flashOrder, queryClient]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const value = useMemo(
    () => ({
      notifications,
      unreadCount,
      newOrderCount,
      isSocketConnected,
      flashingOrderIds,
      markAsRead,
      markAllAsRead,
      clearNewOrderAlerts,
    }),
    [
      notifications,
      unreadCount,
      newOrderCount,
      isSocketConnected,
      flashingOrderIds,
      markAsRead,
      markAllAsRead,
      clearNewOrderAlerts,
    ]
  );

  return (
    <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>
  );
}

// Companion hooks of the provider above — splitting them into their own file
// would churn every consumer import for a hot-reload-only concern.
// eslint-disable-next-line react-refresh/only-export-components
export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error('useNotifications must be used within NotificationProvider');
  }
  return ctx;
}
