import { errorView } from '@/lib/caughtError';
import { api, unwrap } from './api';
import type { ApiResponse } from '@/types';

export type HandOverStatus = 'waiting' | 'received' | 'received_with_difference' | 'rejected' | 'cancelled';

/** One hand-over: what the rider declared, what the office received. */
export interface CashHandOver {
  id: string;
  /** null = received without the rider declaring it. */
  handInId: string | null;
  status: HandOverStatus;
  at: string;
  decidedAt: string | null;
  declared: number | null;
  received: number | null;
  /** received − declared; null when there is nothing to compare. */
  difference: number | null;
  owedBefore: number | null;
  stillOwed: number | null;
  receivedByName: string | null;
  riderNote: string | null;
  officeNote: string | null;
  orderCount: number;
  attaCount: number;
}

export interface RiderCash {
  /** false until migration 82 has run on the server: only the whole balance can be received. */
  supported: boolean;
  owed: number;
  deliveries: number;
  oldestAt: string | null;
  waiting: CashHandOver | null;
  history: CashHandOver[];
}

/** A hand-in waiting for the office (any rider of the city). */
export interface WaitingHandIn {
  id: string;
  riderId: string;
  riderName: string;
  riderPhone?: string | null;
  cityName?: string | null;
  declaredAmount: number;
  note: string | null;
  createdAt: string;
}

export interface ReceiveCashInput {
  password: string;
  /** Counted cash; left out = the whole balance. */
  amount?: number;
  handInId?: string;
  /** The balance on the admin's screen — the server refuses when it moved. */
  expectedOwed?: number;
  /** One per opened dialog, so the same press twice is one receipt. */
  requestId?: string;
  note?: string;
}

export interface ReceiveCashResult {
  id: string;
  amount: number;
  declared?: number | null;
  difference?: number | null;
  stillOwed?: number;
  alreadyDone?: boolean;
}

const failure = (caught: unknown, fallback: string) => {
  const e = errorView(caught);
  return new Error(e?.response?.data?.message || e?.message || fallback);
};

export const riderCashService = {
  getWaiting: async (): Promise<WaitingHandIn[]> => {
    try {
      const res = await api.get<ApiResponse<WaitingHandIn[]>>('/admin/riders/cash-hand-ins');
      return res.data || [];
    } catch (e: unknown) {
      throw failure(e, 'Failed to load cash hand-ins');
    }
  },

  getRiderCash: async (riderId: string): Promise<RiderCash> => {
    try {
      return unwrap(await api.get<ApiResponse<RiderCash>>(`/admin/riders/${riderId}/cash-hand-ins`));
    } catch (e: unknown) {
      throw failure(e, 'Failed to load the rider\'s cash');
    }
  },

  receive: async (riderId: string, input: ReceiveCashInput): Promise<ReceiveCashResult> => {
    try {
      return unwrap(await api.post<ApiResponse<ReceiveCashResult>>(`/admin/riders/${riderId}/cash-settlements/receive`, input));
    } catch (e: unknown) {
      throw failure(e, 'Failed to receive rider cash');
    }
  },

  reject: async (riderId: string, handInId: string, input: { password: string; reason: string }): Promise<void> => {
    try {
      await api.post<ApiResponse<unknown>>(`/admin/riders/${riderId}/cash-hand-ins/${handInId}/reject`, input);
    } catch (e: unknown) {
      throw failure(e, 'Failed to reject the hand-in');
    }
  },
};
