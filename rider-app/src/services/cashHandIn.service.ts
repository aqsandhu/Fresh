import apiService, { ApiError } from './api';
import type { ApiResponse, CashHandOver, HandOverStatus, RiderCash } from '../types';
import { formatCurrency, toNumber, toNumberOrNull } from '../utils/helpers';
import { t } from '../i18n';

const STATUSES: readonly HandOverStatus[] = ['waiting', 'received', 'received_with_difference', 'rejected', 'cancelled'];

/** A hand-over as the server sends it (snake_case, numbers or numeric text). */
type Raw = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

const toHandOver = (r: Raw): CashHandOver => ({
  id: String(r.id),
  handInId: text(r.hand_in_id),
  status: STATUSES.includes(r.status as HandOverStatus) ? (r.status as HandOverStatus) : 'received',
  at: String(r.at),
  decidedAt: text(r.decided_at),
  declared: toNumberOrNull(r.declared),
  received: toNumberOrNull(r.received),
  difference: toNumberOrNull(r.difference),
  stillOwed: toNumberOrNull(r.still_owed),
  receivedByName: text(r.received_by_name),
  riderNote: text(r.rider_note),
  officeNote: text(r.office_note),
});

const check = <T>(response: ApiResponse<T>, fallback: string): T => {
  if (!response.success) throw new ApiError(response.message || fallback, null);
  return response.data as T;
};

export const cashHandInService = {
  async get(): Promise<RiderCash> {
    const raw = check(await apiService.get<ApiResponse<Raw>>('/rider/cash-hand-ins'), 'Failed to load cash hand-overs') || {};
    return {
      supported: raw.supported === true,
      owed: toNumber(raw.owed),
      oldestAt: text(raw.oldest_at),
      waiting: raw.waiting ? toHandOver(raw.waiting as Raw) : null,
      history: ((raw.history as Raw[] | undefined) || []).map(toHandOver),
    };
  },

  /** The same `clientRef` sent again is the same hand-in, however often it arrives. */
  async send(input: { clientRef: string; amount: number; note?: string }): Promise<void> {
    check(
      await apiService.post<ApiResponse<Raw>>('/rider/cash-hand-ins', { client_ref: input.clientRef, amount: input.amount, note: input.note || null }),
      'Failed to send the hand-in'
    );
  },

  async cancel(id: string): Promise<void> {
    check(await apiService.post<ApiResponse<Raw>>(`/rider/cash-hand-ins/${id}/cancel`), 'Failed to cancel the hand-in');
  },
};

/** What the office's confirmation carries (live event). */
export interface CashReceivedEvent {
  amount?: number;
  declared?: number | null;
  difference?: number | null;
  stillOwed?: number;
  message?: string;
}

/** The confirmation in the rider's language; a difference is said plainly. */
export function cashReceivedText(e: CashReceivedEvent | undefined): { title: string; body: string } {
  if (typeof e?.amount !== 'number') return { title: t('notif.cashReceivedTitle'), body: e?.message || '' };
  const received = formatCurrency(e.amount);
  const rest = e.stillOwed ? ` ${t('notif.cashStillOwed', { amount: formatCurrency(e.stillOwed) })}` : '';
  if (!e.difference) return { title: t('notif.cashReceivedTitle'), body: t('notif.cashReceivedBody', { received }) + rest };
  return {
    title: t('notif.cashDiffTitle'),
    body: t('notif.cashDiffBody', { declared: formatCurrency(e.declared), received, difference: formatCurrency(Math.abs(e.difference)) }) + rest,
  };
}
