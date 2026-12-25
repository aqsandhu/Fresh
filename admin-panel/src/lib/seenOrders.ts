/**
 * New orders someone at THIS computer has already looked at — opened, printed,
 * answered with "I've seen it", or moved on. The server's own "unread" flag is
 * simply "still pending", so without this list the alarm would go on ringing
 * while the order is open on the screen. Kept in localStorage: a reload does
 * not ring again, and every open tab of the panel hears about it.
 */
const STORAGE_KEY = 'freshbazar-admin-seen-orders';
/** Longer than any order can ring (orderAlarm.ts), so nothing comes back. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

let seen: Map<string, number> | null = null;
const listeners = new Set<() => void>();

function read(): Map<string, number> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Record<string, number>;
    return new Map(Object.entries(parsed).filter(([, at]) => typeof at === 'number'));
  } catch {
    return new Map();
  }
}

export function isOrderSeen(id: string): boolean {
  seen ??= read();
  return seen.has(id);
}

export function markOrdersSeen(ids: string[]): void {
  const now = Date.now();
  // Start from the stored copy: another tab may have added to it.
  const next = new Map([...(seen ?? []), ...read()]);
  ids.filter(Boolean).forEach((id) => next.set(id, now));
  next.forEach((at, id) => {
    if (now - at > KEEP_MS) next.delete(id);
  });
  seen = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(next)));
  } catch {
    /* storage full or blocked — this tab still remembers */
  }
  listeners.forEach((fn) => fn());
}

/** Called when an order is marked seen, in this tab or another one. */
export function onSeenOrdersChange(fn: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY) return;
    seen = read();
    fn();
  };
  listeners.add(fn);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}
