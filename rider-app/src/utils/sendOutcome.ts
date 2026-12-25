/**
 * What a failed send means for an entry saved on the phone.
 *
 *  refused — our server looked at it and said no (cancelled, reassigned, not
 *            found…). Trying again by itself will not help: a person must look.
 *  kept    — anything else: no signal, timeout, expired sign-in, busy or broken
 *            server, a Wi-Fi login page or a proxy answering in its place. The
 *            entry stays and is sent again.
 */
export interface SendFailure {
  kind: 'refused' | 'kept';
  status: number | null;
  message: string;
  /** Sending anything else now would fail the same way (no signal, signed out). */
  stopAll: boolean;
}

interface FailedRequest {
  message?: string;
  status?: number | null;
  isNetwork?: boolean;
  isAxiosError?: boolean;
  response?: { status?: number; data?: unknown };
}

const serverMessage = (data: unknown): string | null => {
  if (!data || typeof data !== 'object') return null;
  const body = data as { success?: unknown; message?: unknown };
  return body.success === false && typeof body.message === 'string' && body.message ? body.message : null;
};

/** 4xx answers that say nothing about the entry itself. */
const PASSING = [401, 403, 408, 425, 429];
/** An address this server version does not have — an older server, not a refusal. */
const UNKNOWN_ROUTE = /^Route .+ not found$/;

export const readSendFailure = (error: unknown): SendFailure => {
  const e = (error ?? {}) as FailedRequest;
  const status = e.response?.status ?? e.status ?? null;
  const fromServer = serverMessage(e.response?.data);
  const message = fromServer ?? e.message ?? '';
  if (status === null) {
    // No answer at all. Only a dead connection stops the others too: a fault in
    // handling one entry must not hold back the rest.
    return { kind: 'kept', status, message, stopAll: e.isNetwork === true || (e.isAxiosError === true && !e.response) };
  }
  const refused =
    status >= 400 && status < 500 && !PASSING.includes(status) && fromServer !== null && !UNKNOWN_ROUTE.test(fromServer);
  return { kind: refused ? 'refused' : 'kept', status, message, stopAll: !refused && PASSING.includes(status) };
};

/** An error our own code raises for an entry that can never be sent as it is. */
export const refusal = (message: string, status = 400): Error =>
  Object.assign(new Error(message), { response: { status, data: { success: false, message } } });
