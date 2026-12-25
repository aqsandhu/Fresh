import { Platform } from 'react-native';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import apiClient from './api';
import { ApiResponse, Notification } from '@app-types';
import { supportsRemotePush } from '@/lib/expoRuntime';

type NotificationsModule = typeof import('expo-notifications');
type NotificationListPayload = Notification[] | {
  notifications?: Notification[];
  unreadCount?: number;
};

/** Also in app.json (defaultChannel) and in the backend's customerNotify.ts. */
const ORDER_CHANNEL_ID = 'default';

let notificationsModule: NotificationsModule | null = null;
let handlerConfigured = false;

function getNotifications(): NotificationsModule | null {
  if (!supportsRemotePush()) return null;
  if (!notificationsModule) {
    // Lazy load so Expo Go never executes expo-notifications setup at import time.
    notificationsModule = require('expo-notifications') as NotificationsModule;
  }
  if (!handlerConfigured && notificationsModule) {
    notificationsModule.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
    handlerConfigured = true;
  }
  return notificationsModule;
}

class NotificationService {
  /**
   * This phone's push address. Throws when the phone could not give one (no
   * Firebase file in the build, no internet) — see lib/pushRegistration.ts.
   */
  async getPushToken({ ask }: { ask: boolean }): Promise<
    { token: string } | { token: null; reason: 'blocked' | 'unsupported' }
  > {
    const Notifications = getNotifications();
    // An iPhone simulator has no push address. An Android virtual phone has one
    // when it comes with Google Play, so messages can be tested there.
    if (!Notifications || (!Device.isDevice && Platform.OS !== 'android')) {
      return { token: null, reason: 'unsupported' };
    }

    // Android 13+ asks for permission only once the app has a channel, and a
    // message without a channel stays silent in the tray: make it first.
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(ORDER_CHANNEL_ID, {
        name: 'Orders and offers',
        importance: Notifications.AndroidImportance.MAX,
        sound: 'default',
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#2E7D32',
      });
    }

    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted' && ask) {
      ({ status } = await Notifications.requestPermissionsAsync());
    }
    if (status !== 'granted') return { token: null, reason: 'blocked' };

    const { data } = await Notifications.getExpoPushTokenAsync({
      projectId: Constants.expoConfig?.extra?.eas?.projectId,
    });
    return { token: data };
  }

  /**
   * This phone stops receiving messages: its push address is given up on the
   * phone itself, without our server. The next getPushToken gets a new one.
   */
  async stopRemoteMessages(): Promise<void> {
    const Notifications = getNotifications();
    if (!Notifications) return;
    // Off first: otherwise Expo ties the next address the phone gets to the old
    // registration by itself, and the messages come back.
    await Notifications.setAutoServerRegistrationEnabledAsync(false);
    await Notifications.unregisterForNotificationsAsync();
  }

  /** The phone got a new address (app data restored, Google renewed it). */
  addPushTokenListener(handler: () => void): () => void {
    const Notifications = getNotifications();
    if (!Notifications) return () => {};
    const sub = Notifications.addPushTokenListener(() => handler());
    return () => sub.remove();
  }

  async sendPushTokenToServer(token: string): Promise<ApiResponse<{ message: string }>> {
    try {
      const response = await apiClient.post('/notifications/register', { token });
      return response.data;
    } catch {
      return { success: false, data: { message: 'Not available' } };
    }
  }

  async getNotifications(): Promise<ApiResponse<Notification[]>> {
    try {
      const response = await apiClient.get<ApiResponse<NotificationListPayload>>('/notifications');
      const body = response.data;
      const payload = body.data;
      const notifications = Array.isArray(payload) ? payload : payload?.notifications ?? [];
      return { ...body, data: notifications };
    } catch {
      // Report failure so the UI can show a stale/retry state instead of a
      // fake "no notifications" empty state.
      return { success: false, data: [] };
    }
  }

  async markAsRead(id: string): Promise<ApiResponse<Notification>> {
    try {
      const response = await apiClient.patch(`/notifications/${id}/read`);
      return response.data;
    } catch {
      return { success: false, data: {} as Notification };
    }
  }

  async markAllAsRead(): Promise<ApiResponse<{ message: string }>> {
    try {
      const response = await apiClient.patch('/notifications/read-all');
      return response.data;
    } catch {
      return { success: false, data: { message: 'Not available' } };
    }
  }

  async deleteNotification(id: string): Promise<ApiResponse<{ message: string }>> {
    try {
      const response = await apiClient.delete(`/notifications/${id}`);
      return response.data;
    } catch {
      return { success: false, data: { message: 'Not available' } };
    }
  }

  async scheduleLocalNotification(
    title: string,
    body: string,
    data?: Record<string, any>,
    trigger?: import('expo-notifications').NotificationTriggerInput
  ): Promise<string | null> {
    const Notifications = getNotifications();
    if (!Notifications) return null;

    return Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        data: data || {},
        sound: 'default',
      },
      trigger: trigger ?? null,
    });
  }

  async cancelNotification(notificationId: string): Promise<void> {
    const Notifications = getNotifications();
    if (!Notifications) return;
    await Notifications.cancelScheduledNotificationAsync(notificationId);
  }

  async cancelAllNotifications(): Promise<void> {
    const Notifications = getNotifications();
    if (!Notifications) return;
    await Notifications.cancelAllScheduledNotificationsAsync();
  }

  /**
   * Taps on a phone notification, the one that STARTED the app included (that
   * tap happens before any listener exists). Each tap is handed over once.
   */
  addNotificationResponseListener(
    handler: (data: Record<string, any>) => void
  ): () => void {
    const Notifications = getNotifications();
    if (!Notifications) return () => {};
    const seen = new Set<string>();
    const handOver = (response: import('expo-notifications').NotificationResponse | null) => {
      const request = response?.notification?.request;
      const data = request?.content?.data;
      if (!request || !data || typeof data !== 'object' || seen.has(request.identifier)) return;
      seen.add(request.identifier);
      try {
        // Otherwise the next start would open the same order again.
        Notifications.clearLastNotificationResponse();
      } catch {
        /* older module: `seen` still covers this run */
      }
      handler(data as Record<string, any>);
    };
    const sub = Notifications.addNotificationResponseReceivedListener(handOver);
    try {
      handOver(Notifications.getLastNotificationResponse());
    } catch {
      /* nothing to replay */
    }
    return () => sub.remove();
  }

  async sendRiderArrivalNotification(orderId: string): Promise<void> {
    await this.scheduleLocalNotification(
      'Rider Arrived!',
      'Aapka order darwaze par hai! Your rider has arrived.',
      { orderId, type: 'rider_arrived' }
    );
  }
}

export const notificationService = new NotificationService();
export default notificationService;
