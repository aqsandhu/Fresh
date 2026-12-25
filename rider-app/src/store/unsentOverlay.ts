import { QueuedAction, Task, ACTIVE_TASK_STATUSES } from '../types';

/**
 * The server's task lists do not know yet about what the rider did without a
 * signal. These put his unsent entries on top, so a refresh never brings a
 * delivered task back as active while its delivery still waits on the phone.
 */

const isActive = (task: Task): boolean => ACTIVE_TASK_STATUSES.includes(task.status);

export const overlayTask = (task: Task, entries: QueuedAction[]): Task =>
  entries.reduce<Task>((t, e) => {
    if (e.state !== 'queued' || e.payload.taskId !== t.id || !isActive(t)) return t;
    const at = new Date(e.timestamp).toISOString();
    switch (e.payload.action) {
      case 'pickup':
        return { ...t, status: 'in_progress', startedAt: t.startedAt ?? at };
      case 'deliver':
        return { ...t, status: 'completed', completedAt: at };
      case 'fail':
        return { ...t, status: 'failed', completedAt: at, notes: e.payload.reason ?? t.notes };
      default:
        return t;
    }
  }, task);

export const overlayActive = (tasks: Task[], entries: QueuedAction[]): Task[] =>
  tasks.map((t) => overlayTask(t, entries)).filter(isActive);

/** Server list plus deliveries that only this phone knows about (newest first). */
export const overlayCompleted = (tasks: Task[], entries: QueuedAction[]): Task[] => {
  const known = new Set(tasks.map((t) => t.id));
  const waiting = entries
    .filter((e) => e.state === 'queued' && e.payload.action === 'deliver' && e.payload.task && !known.has(e.payload.task.id))
    .map((e) => overlayTask(e.payload.task as Task, [e]))
    .reverse();
  return [...waiting, ...tasks];
};
