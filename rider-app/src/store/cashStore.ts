import { create } from 'zustand';
import { cashHandInService } from '../services/cashHandIn.service';
import { getApiErrorMessage, getApiErrorStatus } from '../services/api';
import { useAuthStore } from './authStore';
import { generateId } from '../utils/helpers';
import type { RiderCash } from '../types';

interface CashState {
  /** Whose cash this is: another rider signing in on this phone never sees it. */
  riderId: string | null;
  data: RiderCash | null;
  busy: boolean;
  load: () => Promise<void>;
  /** null = done; otherwise why not ('no-answer' = it may have arrived). */
  handIn: (amount: number, note: string) => Promise<string | null>;
  cancel: (id: string) => Promise<string | null>;
}

export const NO_ANSWER = 'no-answer';

/**
 * The hand-in that got no answer. Pressed again with the same amount and note it
 * goes out under the same reference, so the server keeps one.
 */
let unanswered: { riderId: string | null; amount: number; note: string; clientRef: string } | null = null;

/** Nothing usable came back (no signal, timeout, server error): it may have arrived. */
const noAnswer = (error: unknown): boolean => (getApiErrorStatus(error) ?? 500) >= 500;

const currentRider = (): string | null => useAuthStore.getState().rider?.id ?? null;

export const useCashStore = create<CashState>((set, get) => ({
  riderId: null,
  data: null,
  busy: false,

  load: async () => {
    const riderId = currentRider();
    if (get().riderId !== riderId) set({ riderId, data: null });
    const data = await cashHandInService.get();
    if (currentRider() === riderId) set({ data });
  },

  handIn: async (amount, note) => {
    if (get().busy) return null;
    const riderId = currentRider();
    const same = unanswered && unanswered.riderId === riderId && unanswered.amount === amount && unanswered.note === note;
    const clientRef = same && unanswered ? unanswered.clientRef : generateId();
    set({ busy: true });
    let problem: string | null = null;
    unanswered = { riderId, amount, note, clientRef };
    try {
      await cashHandInService.send({ clientRef, amount, note });
      unanswered = null;
    } catch (error) {
      problem = noAnswer(error) ? NO_ANSWER : getApiErrorMessage(error);
      if (problem !== NO_ANSWER) unanswered = null;
    }
    // Show what the server has: with a lost answer the hand-in may have arrived.
    await get().load().catch(() => {});
    if (problem === NO_ANSWER && get().data?.waiting?.declared === amount) {
      problem = null;
      unanswered = null;
    }
    set({ busy: false });
    return problem;
  },

  cancel: async (id) => {
    if (get().busy) return null;
    set({ busy: true });
    let problem: string | null = null;
    try {
      await cashHandInService.cancel(id);
    } catch (error) {
      problem = noAnswer(error) ? NO_ANSWER : getApiErrorMessage(error);
    }
    await get().load().catch(() => {});
    set({ busy: false });
    return problem;
  },
}));
