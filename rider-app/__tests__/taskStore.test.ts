// The rider's task store: ordering of the task list, what happens offline
// (queued + optimistic update, the rider keeps working), and replaying queued
// actions when the connection is back.
const mockService = {
  getActiveTasks: jest.fn(),
  getCompletedTasks: jest.fn(),
  getTaskById: jest.fn(),
  getTodayStats: jest.fn(),
  getMyStats: jest.fn(),
  markPickedUp: jest.fn(),
  markDelivered: jest.fn(),
  failTask: jest.fn(),
  requestCustomerCall: jest.fn(),
  markArrived: jest.fn(),
  uploadProof: jest.fn(),
  pinLocation: jest.fn(),
  uploadDoorPicture: jest.fn(),
};
// Getters: the mocks are read when used, not when the module is first loaded.
jest.mock('../src/services/task.service', () => ({ get taskService() { return mockService; } }));
jest.mock('../src/services/api', () => ({
  ApiError: class extends Error {},
  getApiErrorMessage: (e: { message?: string }) => e?.message || 'error',
}));
jest.mock('../src/store/authStore', () => ({ useAuthStore: { getState: () => ({ rider: { id: 'r1' } }) } }));
const mockDuty = { isOnDuty: false, isSwitching: false };
jest.mock('../src/store/dutyStore', () => ({ useDutyStore: { getState: () => mockDuty }, dutyLoaded: async () => undefined }));
const mockPhotos = { keepPhoto: jest.fn(), findPhoto: jest.fn(), forgetPhoto: jest.fn() };
jest.mock('../src/services/proofFiles', () => ({
  keepPhoto: (...a: unknown[]) => mockPhotos.keepPhoto(...a),
  findPhoto: (...a: unknown[]) => mockPhotos.findPhoto(...a),
  forgetPhoto: (...a: unknown[]) => mockPhotos.forgetPhoto(...a),
}));
const mockAuth = { updateDutyStatus: jest.fn(async (on: boolean) => ({ on })) };
jest.mock('../src/services/auth.service', () => ({ __esModule: true, get default() { return mockAuth; } }));

import { useTaskStore, processQueuedAction, QueuedOfflineError } from '../src/store/taskStore';
import { offlineQueue } from '../src/utils/offlineQueue';
import type { Task } from '../src/types';

const task = (id: string, over: Partial<Task> = {}): Task =>
  ({ id, orderId: `o-${id}`, status: 'assigned', sequence: 0, assignedAt: '2026-11-15T08:00:00Z', ...over } as unknown as Task);
const offline = Object.assign(new Error('Network Error'), { isAxiosError: true });
const refused = (message: string, status = 409) =>
  Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status, data: { success: false, message } } });
const store = () => useTaskStore.getState();

beforeEach(async () => {
  // reset (not just clear): a rejection set up in one test must not leak into the next
  for (const m of [...Object.values(mockService), mockAuth.updateDutyStatus, ...Object.values(mockPhotos)]) m.mockReset();
  Object.assign(mockService, { reportSyncIssue: jest.fn(async () => undefined) });
  mockPhotos.keepPhoto.mockImplementation(async (uri: string) => `kept:${uri}`);
  mockPhotos.findPhoto.mockImplementation(async (uri: string) => uri);
  Object.assign(mockDuty, { isOnDuty: false, isSwitching: false });
  // Start with nothing on the phone: let what the last test left go out.
  offlineQueue.configure({ owner: () => 'r1', send: async () => undefined });
  await offlineQueue.processQueue(true);
  await offlineQueue.idle();
  for (const e of offlineQueue.getSnapshot()) await offlineQueue.dismiss(e.id);
  offlineQueue.configure({ send: processQueuedAction });
  store().reset();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('loading', () => {
  it('puts the task in progress first, then by route order, then newest', async () => {
    mockService.getActiveTasks.mockResolvedValue([
      task('a', { sequence: 2 }),
      task('b', { status: 'in_progress', sequence: 9 }),
      task('c', { sequence: 1, assignedAt: '2026-11-15T07:00:00Z' }),
      task('d', { sequence: 1, assignedAt: '2026-11-15T09:00:00Z' }),
    ]);
    await store().fetchActiveTasks();
    expect(store().activeTasks.map((t) => t.id)).toEqual(['b', 'd', 'c', 'a']);
    expect(store().hasLoadedActive).toBe(true);
    expect(store().isLoadingActive).toBe(false);
  });

  it('keeps the error for the screen when loading fails', async () => {
    mockService.getActiveTasks.mockRejectedValue(new Error('Server down'));
    await store().fetchActiveTasks();
    expect(store().lastError).toBe('Server down');
    store().clearError();
    expect(store().lastError).toBeNull();
  });

  it('refreshAll loads lists and stats; a failing stat does not break it', async () => {
    mockService.getActiveTasks.mockResolvedValue([]);
    mockService.getCompletedTasks.mockResolvedValue([task('z', { status: 'completed' })]);
    mockService.getTodayStats.mockRejectedValue(new Error('x'));
    mockService.getMyStats.mockResolvedValue({ deliveries: 4 });
    await store().refreshAll();
    expect(store().completedTasks).toHaveLength(1);
    expect(store().myStats).toEqual({ deliveries: 4 });
    expect(store().todayStats).toBeNull();
  });
});

describe('pickup / delivery', () => {
  beforeEach(() => useTaskStore.setState({ activeTasks: [task('t1')] }));

  it('pickup online: the server answer replaces the task', async () => {
    mockService.markPickedUp.mockResolvedValue(task('t1', { status: 'in_progress' }));
    await store().markPickedUp('t1', 'ok');
    expect(store().activeTasks[0].status).toBe('in_progress');
    expect(store().pendingTaskIds).toEqual([]);
  });

  it('pickup offline: saved on the phone, shown as picked up, and the screen is told it waits', async () => {
    mockService.markPickedUp.mockRejectedValue(offline);
    await expect(store().markPickedUp('t1')).rejects.toBeInstanceOf(QueuedOfflineError);
    expect((await offlineQueue.getQueue())[0].payload).toMatchObject({ action: 'pickup', taskId: 't1' });
    expect(store().activeTasks[0].status).toBe('in_progress');
    expect(store().pendingTaskIds).toEqual([]);
  });

  it('a real server refusal of a pickup is shown and NOT kept', async () => {
    mockService.markPickedUp.mockRejectedValue(refused('Not your task'));
    await expect(store().markPickedUp('t1')).rejects.toThrow('Not your task');
    expect(offlineQueue.getSnapshot()).toEqual([]);
    expect(store().activeTasks[0].status).toBe('assigned');
  });

  it('confirmed, but the task could not be read again: it still counts as done', async () => {
    mockService.markDelivered.mockResolvedValue(null);
    expect(await store().markDelivered('t1')).toMatchObject({ id: 't1', status: 'completed' });
    expect(offlineQueue.getSnapshot()).toEqual([]);
    expect(store().activeTasks).toEqual([]);
  });

  it('delivery online: moves to completed and refreshes the stats', async () => {
    mockService.markDelivered.mockResolvedValue(task('t1', { status: 'completed' }));
    mockService.getTodayStats.mockResolvedValue({ delivered: 1 });
    mockService.getMyStats.mockResolvedValue({});
    await store().markDelivered('t1');
    expect(store().activeTasks).toEqual([]);
    expect(store().completedTasks.map((t) => t.id)).toEqual(['t1']);
    expect(mockService.getTodayStats).toHaveBeenCalled();
  });

  it.each([['no signal', offline], ['a server fault', refused('Internal server error', 500)]])('delivery with %s: saved with its cash and shown as delivered', async (_n, error) => {
    useTaskStore.setState({ activeTasks: [task('t1', { codAmount: 3000, orderNumber: 'FB-9' })] });
    mockService.markDelivered.mockRejectedValue(error);
    await expect(store().markDelivered('t1', 'left at door')).rejects.toBeInstanceOf(QueuedOfflineError);
    expect((await offlineQueue.getQueue())[0].payload).toMatchObject({ action: 'deliver', taskId: 't1', notes: 'left at door', cashAmount: 3000, reference: 'FB-9' });
    expect(store().completedTasks.map((t) => t.id)).toEqual(['t1']);
  });

  it('a refresh does not bring a locally delivered task back while its delivery waits', async () => {
    mockService.markDelivered.mockRejectedValue(offline);
    await store().markDelivered('t1').catch(() => undefined);
    mockService.getActiveTasks.mockResolvedValue([task('t1', { status: 'in_progress' }), task('t2')]);
    mockService.getCompletedTasks.mockResolvedValue([task('t9', { status: 'completed' })]);
    mockService.getTaskById.mockResolvedValue(task('t1', { status: 'in_progress' }));
    await store().refreshAll();
    expect(store().activeTasks.map((t) => t.id)).toEqual(['t2']);
    expect(store().completedTasks.map((t) => t.id)).toEqual(['t1', 't9']);
    expect((await store().fetchTaskById('t1')).status).toBe('completed');
    expect(store().activeTasks.map((t) => t.id)).toEqual(['t2']);
  });

  it('with no signal the task still opens from the copy saved with its entry', async () => {
    mockService.failTask.mockRejectedValue(offline);
    await expect(store().failTask('t1', 'Customer not reachable')).rejects.toBeInstanceOf(QueuedOfflineError);
    expect(store().activeTasks).toEqual([]);
    mockService.getTaskById.mockRejectedValue(offline);
    expect(await store().fetchTaskById('t1')).toMatchObject({ id: 't1', status: 'failed', notes: 'Customer not reachable' });
    await expect(store().fetchTaskById('t5')).rejects.toBe(offline);
  });

  it('a list asked for before the delivery was confirmed does not bring the task back', async () => {
    let answer: (tasks: Task[]) => void = () => undefined;
    mockService.getActiveTasks.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const refresh = store().fetchActiveTasks();
    mockService.markDelivered.mockResolvedValue(task('t1', { status: 'completed' }));
    await store().markDelivered('t1');
    answer([task('t1', { status: 'in_progress' })]);
    await refresh;
    expect(store().activeTasks).toEqual([]);
  });

  it('a refused delivery: the reason on screen, the task stays, the office is told about the cash', async () => {
    useTaskStore.setState({ activeTasks: [task('t1', { status: 'in_progress', codAmount: 500, orderNumber: 'FB-1' })] });
    mockService.markDelivered.mockRejectedValue(refused('Order is cancelled and cannot be delivered'));
    await expect(store().markDelivered('t1')).rejects.toThrow('Order is cancelled and cannot be delivered');
    await offlineQueue.idle();
    expect(store().activeTasks.map((t) => t.id)).toEqual(['t1']);
    expect((mockService as unknown as { reportSyncIssue: jest.Mock }).reportSyncIssue).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'deliver', taskId: 't1', reference: 'FB-1', cashAmount: 500, reason: 'Order is cancelled and cannot be delivered' })
    );
  });

  it('the photo is copied, follows the delivery, and the copy is deleted once it is there', async () => {
    mockService.markDelivered.mockResolvedValue(task('t1', { status: 'completed' }));
    mockService.uploadProof.mockRejectedValueOnce(offline).mockResolvedValue('https://cdn/p.jpg');
    await store().markDelivered('t1', undefined, 'file://cam.jpg');
    await offlineQueue.idle();
    expect((await offlineQueue.getQueue()).map((e) => e.payload.action)).toEqual(['proof']);
    expect(mockPhotos.forgetPhoto).not.toHaveBeenCalled();
    await offlineQueue.processQueue(true);
    await offlineQueue.idle();
    expect(mockService.uploadProof).toHaveBeenLastCalledWith('t1', 'kept:file://cam.jpg', 'delivery');
    expect(mockPhotos.forgetPhoto).toHaveBeenCalledWith('kept:file://cam.jpg');
    expect(store().completedTasks[0].deliveryProofImage).toBe('https://cdn/p.jpg');
  });

  it('a failed task leaves both lists', async () => {
    mockService.failTask.mockResolvedValue(task('t1', { status: 'failed' }));
    await store().failTask('t1', 'customer not home');
    expect(store().activeTasks).toEqual([]);
    expect(store().completedTasks).toEqual([]);
  });
});

describe('at the door', () => {
  beforeEach(() => useTaskStore.setState({ activeTasks: [task('t1')], completedTasks: [task('t9', { status: 'completed' })] }));

  it('calling the customer marks arrival only when the customer was notified', async () => {
    mockService.requestCustomerCall.mockResolvedValueOnce({ number: null, notified: false });
    await store().requestCustomerCall('o-t1');
    expect(store().activeTasks[0].arrivedAt).toBeUndefined();
    mockService.requestCustomerCall.mockResolvedValueOnce({ number: '+92...', notified: true });
    expect(await store().requestCustomerCall('o-t1')).toEqual({ number: '+92...', notified: true });
    expect(store().activeTasks[0].arrivedAt).toBeTruthy();
  });

  it('arrival keeps the server time', async () => {
    mockService.markArrived.mockResolvedValue({ notified: true, arrivedAt: '2026-11-15T10:00:00Z' });
    await store().markArrived('t1');
    expect(store().activeTasks[0].arrivedAt).toBe('2026-11-15T10:00:00Z');
  });

  it('proofs, pin and door picture are stored on the task', async () => {
    mockService.uploadProof.mockResolvedValueOnce('https://cdn/p.jpg').mockResolvedValueOnce('https://cdn/d.jpg');
    await store().uploadProof('t1', 'file://p', 'pickup');
    await store().uploadProof('t9', 'file://d');
    mockService.pinLocation.mockResolvedValue(undefined);
    await store().pinLocation('t1', 32.5, 74.1);
    mockService.uploadDoorPicture.mockResolvedValue('https://cdn/door.jpg');
    await store().uploadDoorPicture('t1', 'file://door');
    const t1 = store().activeTasks[0] as Task & Record<string, unknown>;
    expect(t1.pickupProofImage).toBe('https://cdn/p.jpg');
    expect(t1.location).toEqual({ latitude: 32.5, longitude: 74.1 });
    expect(t1.pinnedBy).toBe('rider');
    expect(t1.doorPictureUrl).toBe('https://cdn/door.jpg');
    expect((store().completedTasks[0] as Task & Record<string, unknown>).deliveryProofImage).toBe('https://cdn/d.jpg');
  });

  it('a socket update upserts; a removal drops it; reset empties all', () => {
    store().upsertTask(task('t2', { status: 'in_progress' }));
    expect(store().activeTasks.map((t) => t.id)).toEqual(['t2', 't1']);
    store().removeTask('t1');
    expect(store().activeTasks.map((t) => t.id)).toEqual(['t2']);
    store().reset();
    expect(store().activeTasks).toEqual([]);
  });
});

describe('sending what was saved', () => {
  const entry = (type: string, payload: object) => ({ type, payload, riderId: 'r1' }) as never;

  it('duty status: only while it is still what the rider wants', async () => {
    mockDuty.isOnDuty = true;
    await processQueuedAction(entry('update_status', { status: 'available' }));
    expect(mockAuth.updateDutyStatus).toHaveBeenLastCalledWith(true, undefined);
    await processQueuedAction(entry('update_status', { status: 'offline' })); // back on duty since
    expect(mockAuth.updateDutyStatus).toHaveBeenCalledTimes(1);
    mockDuty.isOnDuty = false;
    await processQueuedAction(entry('update_status', { status: 'offline', reason: 'location_off' }));
    expect(mockAuth.updateDutyStatus).toHaveBeenLastCalledWith(false, 'location_off');
    mockDuty.isSwitching = true;
    await expect(processQueuedAction(entry('update_status', {}))).rejects.toThrow('Duty is being switched');
  });

  it('pickup, delivery and problem report', async () => {
    mockService.markPickedUp.mockResolvedValue(task('t1', { status: 'in_progress' }));
    mockService.markDelivered.mockResolvedValue(task('t1', { status: 'completed' }));
    mockService.failTask.mockResolvedValue(null);
    await processQueuedAction(entry('task_action', { action: 'pickup', taskId: 't1' }));
    expect(store().activeTasks.map((t) => t.status)).toEqual(['in_progress']);
    await processQueuedAction(entry('task_action', { action: 'deliver', taskId: 't1', notes: 'n' }));
    await processQueuedAction(entry('task_action', { action: 'fail', taskId: 't2', reason: 'Refused' }));
    expect(mockService.markPickedUp).toHaveBeenCalledWith('t1', undefined);
    expect(mockService.markDelivered).toHaveBeenCalledWith('t1', 'n');
    expect(mockService.failTask).toHaveBeenCalledWith('t2', 'Refused');
    expect(store().completedTasks.map((t) => t.id)).toEqual(['t1']);
  });

  it('a photo whose file is gone, or an entry nobody can read, is refused (shown and reported), not retried for ever', async () => {
    mockPhotos.findPhoto.mockResolvedValue(null);
    await expect(processQueuedAction(entry('task_action', { action: 'proof', taskId: 't1', proofUri: 'file://x' }))).rejects.toMatchObject({ response: { status: 410 } });
    await expect(processQueuedAction(entry('task_action', { action: 'pickup' }))).rejects.toMatchObject({ response: { status: 400 } });
    await expect(processQueuedAction(entry('task_action', { action: 'fly', taskId: 't' }))).rejects.toMatchObject({ response: { status: 400 } });
    await expect(processQueuedAction(entry('mystery', {}))).rejects.toMatchObject({ response: { status: 400 } });
  });
});
