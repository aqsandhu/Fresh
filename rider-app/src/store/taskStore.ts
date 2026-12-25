import { create } from 'zustand';
import { Task, DailyStats, RiderStatsData, OffDutyReason, QueuedAction, TaskActionName, TaskActionPayload, taskReference } from '../types';
import { taskService } from '../services/task.service';
import { offlineQueue } from '../utils/offlineQueue';
import { refusal, readSendFailure } from '../utils/sendOutcome';
import { ApiError, getApiErrorMessage } from '../services/api';
import authService from '../services/auth.service';
import { keepPhoto, findPhoto, forgetPhoto } from '../services/proofFiles';
import { overlayTask, overlayActive, overlayCompleted } from './unsentOverlay';
import { t } from '../i18n';

/** Not refused, not sent: saved on the phone, it goes out by itself. */
export class QueuedOfflineError extends Error {
  constructor() {
    super('queued_offline');
    this.name = 'QueuedOfflineError';
  }
}

interface TaskState {
  activeTasks: Task[];
  completedTasks: Task[];
  todayStats: DailyStats | null;
  myStats: RiderStatsData | null;

  isLoadingActive: boolean;
  isLoadingCompleted: boolean;
  hasLoadedActive: boolean;
  hasLoadedCompleted: boolean;
  /** Task ids with an in-flight mutation (button spinners stay local). */
  pendingTaskIds: string[];
  lastError: string | null;

  fetchActiveTasks: () => Promise<void>;
  fetchCompletedTasks: () => Promise<void>;
  fetchTaskById: (taskId: string) => Promise<Task>;
  fetchTodayStats: () => Promise<void>;
  fetchMyStats: () => Promise<void>;
  refreshAll: () => Promise<void>;

  markPickedUp: (taskId: string, notes?: string) => Promise<Task>;
  /** `proofUri`: the photo is kept on the phone and follows the delivery. */
  markDelivered: (taskId: string, notes?: string, proofUri?: string | null) => Promise<Task>;
  failTask: (taskId: string, reason: string) => Promise<Task>;
  requestCustomerCall: (orderId: string) => Promise<{ number: string | null; notified: boolean }>;
  markArrived: (taskId: string) => Promise<{ notified: boolean; arrivedAt: string | null }>;
  uploadProof: (taskId: string, imageUri: string, stage?: 'pickup' | 'delivery') => Promise<string>;
  pinLocation: (taskId: string, latitude: number, longitude: number) => Promise<void>;
  uploadDoorPicture: (taskId: string, imageUri: string) => Promise<string>;

  /** Merge a fresh task into the lists (used by detail screen + socket). */
  upsertTask: (task: Task) => void;
  removeTask: (taskId: string) => void;
  clearError: () => void;
  reset: () => void;
}

const sortActive = (tasks: Task[]): Task[] =>
  [...tasks].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'in_progress' ? -1 : 1;
    if ((a.sequence ?? 0) !== (b.sequence ?? 0)) return (a.sequence ?? 0) - (b.sequence ?? 0);
    return (b.assignedAt || '').localeCompare(a.assignedAt || '');
  });

const initial = {
  activeTasks: [] as Task[],
  completedTasks: [] as Task[],
  todayStats: null as DailyStats | null,
  myStats: null as RiderStatsData | null,
  isLoadingActive: false,
  isLoadingCompleted: false,
  hasLoadedActive: false,
  hasLoadedCompleted: false,
  pendingTaskIds: [] as string[],
  lastError: null as string | null,
};

/**
 * When a task was finished here. A list that was asked for before that moment
 * is out of date about it and must not bring the task back as active.
 */
const finishedAt = new Map<string, number>();
let clock = 0;
const tick = (): number => (clock += 1);

export const useTaskStore = create<TaskState>((set, get) => {
  const setPending = (taskId: string, pending: boolean) =>
    set((s) => ({
      pendingTaskIds: pending
        ? s.pendingTaskIds.includes(taskId)
          ? s.pendingTaskIds
          : [...s.pendingTaskIds, taskId]
        : s.pendingTaskIds.filter((id) => id !== taskId),
    }));

  const applyTask = (fresh: Task) => {
    const task = overlayTask(fresh, offlineQueue.getSnapshot());
    set((s) => {
      const isActive = task.status === 'assigned' || task.status === 'in_progress';
      const active = s.activeTasks.filter((t) => t.id !== task.id);
      const completed = s.completedTasks.filter((t) => t.id !== task.id);
      if (isActive) active.push(task);
      else if (task.status === 'completed') completed.unshift(task);
      return { activeTasks: sortActive(active), completedTasks: completed };
    });
  };

  /**
   * Save the step on the phone, then try to send it. Returns the task as it
   * stands now; throws QueuedOfflineError while it waits, ApiError when refused.
   */
  const perform = async (
    action: TaskActionName,
    taskId: string,
    details: Pick<TaskActionPayload, 'notes' | 'reason'>,
    proofUri?: string | null
  ): Promise<Task> => {
    setPending(taskId, true);
    const rider = currentRiderId();
    // The session can end while the request is on its way; the lists are the next rider's then.
    const show = (task: Task) => {
      if (currentRiderId() === rider) applyTask(task);
    };
    try {
      const local = [...get().activeTasks, ...get().completedTasks].find((x) => x.id === taskId);
      const { items: _items, ...summary } = local ?? ({} as Task);
      const outcome = await offlineQueue.submit({
        action,
        taskId,
        ...details,
        proofUri: proofUri ? await keepPhoto(proofUri, taskId) : undefined,
        reference: local ? taskReference(local) : undefined,
        cashAmount: action === 'deliver' ? local?.codAmount ?? null : undefined,
        task: local ? summary : undefined,
      });
      if (outcome.kind === 'refused') throw new ApiError(outcome.message, outcome.status);
      if (outcome.kind === 'kept') {
        if (!outcome.saved) throw new ApiError(t('unsent.phoneFull'), null);
        if (local) show(local); // the overlay shows the step as done
        throw new QueuedOfflineError();
      }
      const done: Partial<Record<TaskActionName, Task['status']>> = { pickup: 'in_progress', deliver: 'completed', fail: 'failed' };
      const task =
        (outcome.result as Task | null) ??
        ({ ...local, id: taskId, status: done[action], ...(action === 'pickup' ? {} : { completedAt: new Date().toISOString() }) } as Task);
      show(task);
      return task;
    } finally {
      setPending(taskId, false);
    }
  };

  return {
    ...initial,

    fetchActiveTasks: async () => {
      set({ isLoadingActive: true });
      const asked = tick();
      try {
        const [tasks] = await Promise.all([taskService.getActiveTasks(), offlineQueue.load()]);
        const current = tasks.filter((task) => (finishedAt.get(task.id) ?? 0) < asked);
        set({ activeTasks: sortActive(overlayActive(current, offlineQueue.getSnapshot())), hasLoadedActive: true, lastError: null });
      } catch (error) {
        set({ lastError: getApiErrorMessage(error) });
      } finally {
        set({ isLoadingActive: false });
      }
    },

    fetchCompletedTasks: async () => {
      set({ isLoadingCompleted: true });
      try {
        const [tasks] = await Promise.all([taskService.getCompletedTasks(), offlineQueue.load()]);
        set({ completedTasks: overlayCompleted(tasks, offlineQueue.getSnapshot()), hasLoadedCompleted: true, lastError: null });
      } catch (error) {
        set({ lastError: getApiErrorMessage(error) });
      } finally {
        set({ isLoadingCompleted: false });
      }
    },

    fetchTaskById: async (taskId) => {
      await offlineQueue.load();
      try {
        const task = await taskService.getTaskById(taskId);
        applyTask(task);
        return overlayTask(task, offlineQueue.getSnapshot());
      } catch (error) {
        // No signal, but this phone has an unsent step of the task: show the
        // copy saved with it instead of "not found".
        const unsent = offlineQueue.getSnapshot();
        const saved = unsent.find((e) => e.payload.taskId === taskId && e.payload.task)?.payload.task;
        if (!saved || readSendFailure(error).kind === 'refused') throw error;
        return overlayTask(saved, unsent);
      }
    },

    fetchTodayStats: async () => {
      try {
        set({ todayStats: await taskService.getTodayStats() });
      } catch (error) {
        console.warn('[TaskStore] today stats:', getApiErrorMessage(error));
      }
    },

    fetchMyStats: async () => {
      try {
        set({ myStats: await taskService.getMyStats() });
      } catch (error) {
        console.warn('[TaskStore] stats:', getApiErrorMessage(error));
      }
    },

    refreshAll: async () => {
      await Promise.all([get().fetchActiveTasks(), get().fetchCompletedTasks(), get().fetchTodayStats(), get().fetchMyStats()]);
    },

    markPickedUp: (taskId, notes) => perform('pickup', taskId, { notes }),

    markDelivered: async (taskId, notes, proofUri) => {
      const task = await perform('deliver', taskId, { notes }, proofUri);
      get().fetchTodayStats();
      get().fetchMyStats();
      return task;
    },

    failTask: (taskId, reason) => perform('fail', taskId, { reason }),

    requestCustomerCall: async (orderId) => {
      const result = await taskService.requestCustomerCall(orderId);
      if (result.notified) {
        const now = new Date().toISOString();
        set((s) => ({
          activeTasks: s.activeTasks.map((t) => (t.orderId === orderId ? { ...t, arrivedAt: now } : t)),
        }));
      }
      return { number: result.number, notified: result.notified };
    },

    markArrived: async (taskId) => {
      const result = await taskService.markArrived(taskId);
      const arrivedAt = result.arrivedAt || new Date().toISOString();
      set((s) => ({
        activeTasks: s.activeTasks.map((t) => (t.id === taskId ? { ...t, arrivedAt } : t)),
      }));
      return { notified: result.notified, arrivedAt };
    },

    uploadProof: async (taskId, imageUri, stage = 'delivery') => {
      const url = await taskService.uploadProof(taskId, imageUri, stage);
      const field = stage === 'pickup' ? 'pickupProofImage' : 'deliveryProofImage';
      set((s) => {
        const patch = (t: Task) => (t.id === taskId ? { ...t, [field]: url } : t);
        return { activeTasks: s.activeTasks.map(patch), completedTasks: s.completedTasks.map(patch) };
      });
      return url;
    },

    pinLocation: async (taskId, latitude, longitude) => {
      await taskService.pinLocation(taskId, latitude, longitude);
      set((s) => {
        const patch = (t: Task) =>
          t.id === taskId ? { ...t, location: { latitude, longitude }, hasPin: true, pinnedBy: 'rider' } : t;
        return { activeTasks: s.activeTasks.map(patch), completedTasks: s.completedTasks.map(patch) };
      });
    },

    uploadDoorPicture: async (taskId, imageUri) => {
      const url = await taskService.uploadDoorPicture(taskId, imageUri);
      set((s) => {
        const patch = (t: Task) => (t.id === taskId ? { ...t, doorPictureUrl: url } : t);
        return { activeTasks: s.activeTasks.map(patch), completedTasks: s.completedTasks.map(patch) };
      });
      return url;
    },

    upsertTask: applyTask,

    removeTask: (taskId) =>
      set((s) => ({
        activeTasks: s.activeTasks.filter((t) => t.id !== taskId),
        completedTasks: s.completedTasks.filter((t) => t.id !== taskId),
      })),

    clearError: () => set({ lastError: null }),
    reset: () => set({ ...initial }),
  };
});

/** Status we give a photo entry whose file has disappeared. */
export const PHOTO_GONE = 410;

const currentRiderId = (): string | null => {
  // Lazy to avoid the import cycle authStore → taskStore → api → authStore.
  const { useAuthStore } = require('./authStore') as typeof import('./authStore');
  return useAuthStore.getState().rider?.id ?? null;
};

/** A duty switch that waited: only sent while it is still what the rider wants. */
const sendDutyStatus = async (status: string, reason?: OffDutyReason): Promise<void> => {
  const { useDutyStore, dutyLoaded } = require('./dutyStore') as typeof import('./dutyStore');
  await dutyLoaded();
  const duty = useDutyStore.getState();
  if (duty.isSwitching) throw new Error('Duty is being switched right now');
  if (duty.isOnDuty !== (status === 'available')) return; // changed since — that newer choice was sent itself
  await authService.updateDutyStatus(status === 'available', reason);
};

/** Send one entry saved on the phone to the server (used by offlineQueue only). */
export const processQueuedAction = async (entry: QueuedAction): Promise<unknown> => {
  if (entry.type === 'update_status') return sendDutyStatus(String(entry.payload.status || 'offline'), entry.payload.reason as OffDutyReason | undefined);
  const { action, taskId, notes, reason, proofUri } = entry.payload;
  if (entry.type !== 'task_action' || !taskId) throw refusal('This saved entry cannot be read');

  if (action === 'proof') {
    const file = proofUri ? await findPhoto(proofUri) : null;
    if (!file) throw refusal('The delivery photo is no longer on the rider\'s phone', PHOTO_GONE);
    return useTaskStore.getState().uploadProof(taskId, file, 'delivery');
  }

  let task: Task | null;
  if (action === 'pickup') task = await taskService.markPickedUp(taskId, notes);
  else if (action === 'deliver') task = await taskService.markDelivered(taskId, notes);
  else if (action === 'fail') task = await taskService.failTask(taskId, reason || 'Problem reported by the rider');
  else throw refusal(`Unknown saved entry: ${String(action)}`);

  // Another rider may have signed in while this was on its way.
  if (currentRiderId() === entry.riderId) {
    if (action !== 'pickup') finishedAt.set(taskId, tick());
    if (task) useTaskStore.getState().upsertTask(task);
  }
  return task;
};

offlineQueue.configure({
  send: processQueuedAction,
  report: (entry, reportId) =>
    taskService.reportSyncIssue({
      entryId: reportId,
      action: entry.payload.action ?? 'deliver',
      taskId: entry.payload.taskId,
      reference: entry.payload.reference,
      reason: entry.refusal?.message ?? '',
      savedAt: entry.timestamp,
      cashAmount: entry.payload.cashAmount,
    }),
  discard: (entry) => {
    if (entry.payload.proofUri) forgetPhoto(entry.payload.proofUri);
  },
});

export default useTaskStore;
