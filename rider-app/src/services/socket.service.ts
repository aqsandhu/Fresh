import { io, Socket } from 'socket.io-client';
import { API_BASE_URL } from '../utils/constants';
import { useAuthStore } from '../store/authStore';
import { useTaskStore } from '../store/taskStore';
import { useCashStore } from '../store/cashStore';
import { notificationService } from './notification.service';
import { cashReceivedText, type CashReceivedEvent } from './cashHandIn.service';
import { formatCurrency } from '../utils/helpers';
import { refreshAccessToken } from '../lib/tokenRefresh';
import { t } from '../i18n';

// Lazy: dutyStore imports this file.
const duty = () => (require('../store/dutyStore') as typeof import('../store/dutyStore')).useDutyStore.getState();

/** Order whose chat screen is currently open — suppress its chat toasts. */
let activeChatOrderId: string | null = null;
export const setActiveChatOrder = (orderId: string | null) => {
  activeChatOrderId = orderId;
};

/**
 * Socket.IO client for the rider app: realtime assignments, cancellations,
 * chat and location streaming. One socket per authenticated rider.
 */
class SocketService {
  private socket: Socket | null = null;
  private reviving: ReturnType<typeof setTimeout> | null = null;
  private refusals = 0;
  /** Orders being followed (chat) — re-joined after every reconnect. */
  private orderRooms = new Set<string>();
  private static instance: SocketService;

  static getInstance(): SocketService {
    if (!SocketService.instance) SocketService.instance = new SocketService();
    return SocketService.instance;
  }

  connect() {
    if (!useAuthStore.getState().token) return;

    // Sign-out tears the socket down, so an existing one is this rider's. It
    // may have stopped trying (see `revive`): start it again.
    if (this.socket) {
      if (!this.socket.connected && !this.socket.active) this.socket.connect();
      return;
    }

    const baseUrl = API_BASE_URL.replace(/\/api\/?$/, '');
    const socket = io(baseUrl, {
      // Asked again for every attempt: always the newest token, never the one
      // from 15 minutes ago.
      auth: (cb: (data: object) => void) => cb({ token: useAuthStore.getState().token }),
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 2000,
      reconnectionDelayMax: 15000,
      randomizationFactor: 0.5,
    });
    this.socket = socket;

    socket.on('connect_error', (err) => {
      console.warn('[Socket] connect_error:', err.message);
      // Still `active` = no signal, socket.io tries again itself. Not active =
      // the server refused the token; socket.io gives up for good after that.
      if (!socket.active) this.revive(true);
    });
    socket.on('connect', () => {
      console.log('[Socket] connected');
      this.refusals = 0;
      // Rooms live on the server per connection — join them again after a reconnect.
      this.orderRooms.forEach((orderId) => socket.emit('order:subscribe', orderId));
      // Re-sync in case we missed events while disconnected.
      useTaskStore.getState().fetchActiveTasks().catch(() => {});
      duty().followServer().catch(() => {});
    });
    socket.on('disconnect', (reason) => {
      console.log('[Socket] disconnected:', reason);
      // The server hung up (sign-in expired, server restarted): same story.
      if (reason === 'io server disconnect') this.revive(false);
    });

    // ── Rider events ──────────────────────────────────────────────────────
    this.socket.on('rider:new_assignment', (data: { orderId?: string; orderNumber?: string; taskId?: string }) => {
      useTaskStore.getState().fetchActiveTasks().catch(() => {});
      notificationService
        .notifyNewTask({ orderId: data?.orderId, orderNumber: data?.orderNumber, taskId: data?.taskId })
        .catch(() => {});
    });

    this.socket.on('rider:task_cancelled', (data: { orderId?: string; orderNumber?: string; taskId?: string }) => {
      if (data?.taskId) useTaskStore.getState().removeTask(data.taskId);
      useTaskStore.getState().fetchActiveTasks().catch(() => {});
      notificationService
        .notifyTaskCancelled({ orderId: data?.orderId, orderNumber: data?.orderNumber, taskId: data?.taskId })
        .catch(() => {});
    });

    // Office changed something on a live task (re-weighed → new cash amount,
    // phone revealed, marked delivered by admin…) — re-sync and tell the rider.
    this.socket.on(
      'rider:task_updated',
      (data: { orderId?: string; orderNumber?: string; taskId?: string; message?: string; status?: string }) => {
        useTaskStore.getState().fetchActiveTasks().catch(() => {});
        if (data?.status === 'completed') useTaskStore.getState().fetchCompletedTasks().catch(() => {});
        if (data?.message) {
          notificationService
            .notifyTaskUpdated({ orderId: data.orderId, orderNumber: data.orderNumber, taskId: data.taskId, message: data.message })
            .catch(() => {});
        }
      }
    );

    // Admin blocked / removed this rider or changed his login → sign out now.
    this.socket.on('rider:account_blocked', (data: { message?: string; reason?: string }) => {
      useAuthStore.getState().endSession(data?.message || data?.reason || t('auth.accountBlocked'));
    });

    // Admin flipped the duty switch from the panel.
    this.socket.on('rider:status_changed', (data: { status?: string }) => {
      if (data?.status === 'offline' || data?.status === 'on_leave') {
        duty().endedByOffice().catch(() => {});
      }
    });

    // Office counted the cash this rider handed over, or did not accept it.
    const refreshCash = () => {
      useTaskStore.getState().fetchMyStats().catch(() => {});
      useCashStore.getState().load().catch(() => {});
    };
    this.socket.on('rider:cash_received', (data: CashReceivedEvent) => {
      refreshCash();
      const { title, body } = cashReceivedText(data);
      notificationService.notifyInfo(title, body).catch(() => {});
    });
    this.socket.on('rider:cash_rejected', (data: { declared?: number; reason?: string; message?: string }) => {
      refreshCash();
      const body = typeof data?.declared === 'number'
        ? t('notif.cashRejectedBody', { declared: formatCurrency(data.declared), reason: data.reason || '—' })
        : data?.message || '';
      notificationService.notifyInfo(t('notif.cashRejectedTitle'), body).catch(() => {});
    });

    // A subscribed order changed (admin cancel/deliver, etc.) — re-sync.
    this.socket.on('order:update', (data: { orderId?: string; status?: string }) => {
      if (data?.status === 'cancelled' || data?.status === 'delivered' || data?.status === 'refunded') {
        useTaskStore.getState().fetchActiveTasks().catch(() => {});
      }
    });

    this.socket.on(
      'chat:notification',
      (data: { orderId?: string; message?: string; senderName?: string; senderType?: string }) => {
        if (data?.senderType === 'rider') return;
        if (data?.orderId && data.orderId === activeChatOrderId) return;
        notificationService
          .notifyChat({ orderId: data?.orderId, senderName: data?.senderName, message: data?.message })
          .catch(() => {});
      }
    );
  }

  /** Connect again after a refusal, with a fresh token; later and later when it keeps failing. */
  private revive(needsNewToken: boolean) {
    if (this.reviving) return;
    const wait = Math.min(1000 * 2 ** this.refusals, 60_000);
    this.refusals += 1;
    this.reviving = setTimeout(() => {
      void (async () => {
        // Null = no signal just now, or signed out (then there is no socket left).
        if (needsNewToken) await refreshAccessToken().catch(() => null);
        this.reviving = null;
        this.connect();
      })();
    }, wait);
  }

  /** The app got a new access token: use it at once if the connection is down. */
  tokenRefreshed() {
    if (this.socket) this.connect();
  }

  disconnect() {
    if (this.reviving) clearTimeout(this.reviving);
    this.reviving = null;
    this.refusals = 0;
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
  }

  getSocket(): Socket | null {
    return this.socket;
  }

  isConnected(): boolean {
    return this.socket?.connected ?? false;
  }

  // ── Order rooms ───────────────────────────────────────────────────────────
  subscribeToOrder(orderId: string) {
    this.orderRooms.add(orderId);
    this.socket?.emit('order:subscribe', orderId);
  }

  unsubscribeFromOrder(orderId: string) {
    this.orderRooms.delete(orderId);
    this.socket?.emit('order:unsubscribe', orderId);
  }

  // ── Chat ──────────────────────────────────────────────────────────────────
  sendChatMessage(orderId: string, message: string) {
    this.socket?.emit('chat:send', { orderId, message });
  }

  emitTyping(orderId: string, isTyping: boolean) {
    this.socket?.emit('chat:typing', { orderId, isTyping });
  }

  // ── Location ──────────────────────────────────────────────────────────────
  /** False = not connected, nothing sent (a position kept for later would be an old one). */
  emitLocation(riderId: string, latitude: number, longitude: number, accuracy?: number): boolean {
    if (!this.socket?.connected) return false;
    this.socket.emit('rider:location', { riderId, latitude, longitude, accuracy: accuracy ?? null });
    return true;
  }

  // ── Generic ───────────────────────────────────────────────────────────────
  on(event: string, callback: (data: any) => void) {
    this.socket?.on(event, callback);
  }

  off(event: string, callback?: (data: any) => void) {
    if (callback) this.socket?.off(event, callback);
    else this.socket?.off(event);
  }
}

export const socketService = SocketService.getInstance();
export default socketService;
