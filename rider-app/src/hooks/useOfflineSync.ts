import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { offlineQueue, type ReplayResult } from '../utils/offlineQueue';
import { useTaskStore } from '../store/taskStore';
import { notificationService } from '../services/notification.service';
import { t } from '../i18n';
import type { QueuedAction, TaskActionName } from '../types';

const EVERY_MS = 30_000;

/** What the entry is, in the rider's language: "Delivery", "Pickup"… */
export const unsentKindKey = (entry: QueuedAction) => `unsent.kind.${(entry.payload.action ?? 'deliver') as TaskActionName}` as const;

const afterReplay = async (replay: Promise<ReplayResult>): Promise<void> => {
  try {
    const { sent, refused } = await replay;
    if (sent.length || refused.length) await useTaskStore.getState().refreshAll();
    for (const e of refused) {
      await notificationService.notifyInfo(
        t('unsent.refusedTitle', { what: t(unsentKindKey(e)), reference: e.payload.reference ?? '' }),
        t('unsent.refusedBody', { reason: e.refusal?.message ?? '' })
      );
    }
  } catch (error) {
    console.error('[OfflineSync] failed:', error);
  }
};

let latest: { replay: Promise<ReplayResult>; done: Promise<void> } | null = null;

/**
 * Send what waits on the phone, then show the server's view of the tasks.
 * `force` also tries entries whose waiting time after a failure is not over.
 */
export const sendUnsent = (force: boolean): Promise<void> => {
  const replay = offlineQueue.processQueue(force);
  // Several callers can share one replay; its result is handled once.
  if (latest?.replay !== replay) latest = { replay, done: afterReplay(replay) };
  return latest.done;
};

/**
 * Runs while a rider is signed in: sends unsent entries at once on start /
 * sign-in, when the app comes to the front and when the connection returns —
 * and every 30 s while anything waits, because on a weak signal the phone says
 * "connected" all along and no such moment ever comes.
 */
export const useOfflineSync = (isOffline: boolean): void => {
  const wasOffline = useRef(false);

  useEffect(() => {
    void sendUnsent(true);
    const timer = setInterval(() => {
      void offlineQueue.hasWork().then((work) => (work ? sendUnsent(false) : undefined));
    }, EVERY_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void sendUnsent(true);
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (wasOffline.current && !isOffline) void sendUnsent(true);
    wasOffline.current = isOffline;
  }, [isOffline]);
};

/** Live list of the signed-in rider's task entries on the phone (all, or of one task). */
export const useUnsentEntries = (taskId?: string): QueuedAction[] => {
  const all = useSyncExternalStore(offlineQueue.subscribe, offlineQueue.getSnapshot);
  useEffect(() => {
    void offlineQueue.load();
  }, []);
  return useMemo(() => all.filter((e) => e.type === 'task_action' && (!taskId || e.payload.taskId === taskId)), [all, taskId]);
};
