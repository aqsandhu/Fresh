/**
 * One computer, several panel tabs: only one may ring, or the sounds play on
 * top of one another. Before ringing, a tab takes a short lease in
 * localStorage; the others see it and stay silent. A closed tab gives it back,
 * a crashed one loses it when it runs out — the next tab then takes over.
 * Only a tab that is really able to play asks (alarmSound.ts), so a tab the
 * browser keeps silent never holds the turn.
 */
export const SOUND_TURN_KEY = 'freshbazar-admin-sound-turn';
/** A little over two rings, so the ringing tab always renews it in time. */
export const SOUND_TURN_MS = 12_000;
/** Two tabs may write at the same moment; the last one written wins. */
const SETTLE_MS = 80;

export interface SoundTurn {
  take: () => Promise<boolean>;
  release: () => void;
}

export function createSoundTurn(tabId: string = Math.random().toString(36).slice(2)): SoundTurn {
  const holder = (): string | null => {
    try {
      const lease = JSON.parse(localStorage.getItem(SOUND_TURN_KEY) || 'null') as { id: string; until: number } | null;
      if (!lease || typeof lease.until !== 'number') return null;
      const left = lease.until - Date.now();
      // Out of time — or absurdly far ahead (the computer's clock was changed).
      return left > 0 && left <= SOUND_TURN_MS ? lease.id : null;
    } catch {
      return null;
    }
  };

  return {
    async take() {
      const current = holder();
      if (current && current !== tabId) return false;
      try {
        localStorage.setItem(SOUND_TURN_KEY, JSON.stringify({ id: tabId, until: Date.now() + SOUND_TURN_MS }));
      } catch {
        return true; // no storage to agree in: better two sounds than none
      }
      if (current === tabId) return true;
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      const winner = holder();
      return winner === null || winner === tabId;
    },
    release() {
      if (holder() !== tabId) return;
      try {
        localStorage.removeItem(SOUND_TURN_KEY);
      } catch {
        /* it runs out by itself */
      }
    },
  };
}
