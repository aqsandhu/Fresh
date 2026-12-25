/**
 * Keeps the panel's live connection up for as long as an admin is signed in.
 *
 * Socket.IO's own reconnection is switched off (services/socket.ts): it gave
 * up after five tries, and it reused the token of the first connection, which
 * is long expired after an outage. Here every attempt gets a valid token
 * first, and attempts never stop: 1 s, 2 s, 4 s … at most 30 s apart, with a
 * random part so that all panels do not come back in the same second. The
 * network returning, or someone coming back to the tab, tries at once.
 */
import type { Socket } from 'socket.io-client';
import { getValidAdminAccessToken } from '@/lib/adminTokenRefresh';
import { connectSocket, disconnectSocket, reconnectSocket } from '@/services/socket';

const MAX_DELAY_MS = 30_000;
/** An attempt that is neither accepted nor refused by then has failed. */
const ATTEMPT_TIMEOUT_MS = 20_000;

/** Wait before attempt `n` (0 = the first retry): half fixed, half random. */
export function retryDelay(n: number, random: number = Math.random()): number {
  const full = Math.min(MAX_DELAY_MS, 1000 * 2 ** Math.min(n, 10));
  return full / 2 + (full / 2) * random;
}

const isAuthError = (message: string) => /jwt|expired|auth|token/i.test(message);

export function startLiveConnection(onChange: (connected: boolean) => void): () => void {
  let stopped = false;
  let current = 0; // number of the attempt under way; 0 = none
  let attempts = 0;
  let connected = false;
  let failures = 0;
  let refusedToken = false;
  let socket: Socket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let attemptTimer: ReturnType<typeof setTimeout> | undefined;

  const setConnected = (value: boolean) => {
    if (connected === value || stopped) return;
    connected = value;
    onChange(value);
  };

  const retryLater = (delay = retryDelay(failures)) => {
    current = 0;
    clearTimeout(attemptTimer);
    clearTimeout(retryTimer);
    if (stopped) return;
    failures += 1;
    retryTimer = setTimeout(attempt, delay);
  };

  const onConnect = () => {
    clearTimeout(attemptTimer);
    clearTimeout(retryTimer);
    current = 0;
    failures = 0;
    refusedToken = false;
    setConnected(true);
  };
  const onDisconnect = (reason: string) => {
    setConnected(false);
    if (reason !== 'io client disconnect') retryLater();
  };
  const onConnectError = (err: Error) => {
    // A refused token: a fresh one usually works at once — but only once, so
    // an account that is no longer allowed in does not hammer the server.
    const now = isAuthError(err.message) && !refusedToken;
    refusedToken = refusedToken || now;
    retryLater(now ? 0 : undefined);
  };

  async function attempt(): Promise<void> {
    if (stopped || current || connected) return;
    attempts += 1;
    const mine = attempts;
    current = mine;
    clearTimeout(retryTimer);
    // Covers a token request or a handshake that hangs without any answer.
    attemptTimer = setTimeout(() => {
      socket?.disconnect();
      retryLater();
    }, ATTEMPT_TIMEOUT_MS);
    const token = await getValidAdminAccessToken().catch(() => null);
    if (stopped || current !== mine) return;
    if (!token) return retryLater(); // server or network down: not signed out
    if (socket) {
      reconnectSocket(token);
      return;
    }
    socket = connectSocket(token);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    if (socket.connected) onConnect();
  }

  const tryNow = () => {
    if (connected || document.visibilityState === 'hidden') return;
    failures = 0;
    void attempt();
  };
  const onOnline = () => {
    if (connected) return;
    failures = 0;
    void attempt();
  };
  // The browser knows at once; the socket itself would notice after ~85 s.
  const onOffline = () => {
    socket?.disconnect();
    setConnected(false);
    retryLater();
  };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  window.addEventListener('focus', tryNow);
  document.addEventListener('visibilitychange', tryNow);
  void attempt();

  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearTimeout(attemptTimer);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('focus', tryNow);
    document.removeEventListener('visibilitychange', tryNow);
    socket?.off('connect', onConnect);
    socket?.off('disconnect', onDisconnect);
    socket?.off('connect_error', onConnectError);
    disconnectSocket();
  };
}
