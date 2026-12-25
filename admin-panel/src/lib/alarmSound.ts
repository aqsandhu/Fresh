/**
 * The panel's sounds: the loud new-order alarm (public/sounds/new-order.wav,
 * made by scripts/make-order-alarm-sound.js) and a short chime for the other
 * notices.
 *
 * Browsers keep a page silent until someone has clicked or typed in it. The
 * AudioContext tells us so ("suspended"), which is what `status` reports: the
 * panel then shows a "Turn on sound" bar instead of failing in silence.
 * On/off and volume are remembered per computer (localStorage).
 */
import { createSoundTurn } from '@/lib/soundTurn';

export const ALARM_SOUND_URL = '/sounds/new-order.wav';
const STORAGE_KEY = 'freshbazar-admin-sound';
/** "On" but inaudible would be a trap — off has its own switch and warning. */
export const MIN_VOLUME = 0.2;

export interface SoundState {
  enabled: boolean;
  volume: number;
  /** blocked = the browser wants a click first (or has no sound at all). */
  status: 'checking' | 'blocked' | 'ready';
}

function readPrefs(): Pick<SoundState, 'enabled' | 'volume'> {
  try {
    const p = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Partial<SoundState>;
    const volume = typeof p.volume === 'number' ? Math.min(1, Math.max(MIN_VOLUME, p.volume)) : 1;
    return { enabled: p.enabled !== false, volume };
  } catch {
    return { enabled: true, volume: 1 };
  }
}

let state: SoundState = { ...readPrefs(), status: 'checking' };
const listeners = new Set<() => void>();
let context: AudioContext | null = null;
let alarmFile: AudioBuffer | null = null;
let loading: Promise<void> | null = null;
let busyUntil = 0;
const turn = createSoundTurn();

function setState(patch: Partial<SoundState>): void {
  const next = { ...state, ...patch };
  if (next.enabled === state.enabled && next.volume === state.volume && next.status === state.status) return;
  state = next;
  listeners.forEach((fn) => fn());
}

export const getSoundState = (): SoundState => state;
export function subscribeSound(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Get the file while the connection is up, so the alarm also works offline. */
function loadAlarmFile(ctx: AudioContext): Promise<void> {
  if (alarmFile) return Promise.resolve();
  loading ??= (async () => {
    try {
      const res = await fetch(ALARM_SOUND_URL);
      if (res.ok) alarmFile = await ctx.decodeAudioData(await res.arrayBuffer());
    } catch {
      /* the built-in tone plays instead; tried again at the next ring */
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Is this page allowed to play now? Also (inside a click) asks for it. */
async function ready(): Promise<AudioContext | null> {
  if (!context) {
    if (typeof AudioContext === 'undefined') {
      setState({ status: 'blocked' });
      return null;
    }
    context = new AudioContext();
    context.onstatechange = () => {
      if (state.status !== 'checking') setState({ status: context?.state === 'running' ? 'ready' : 'blocked' });
    };
  }
  const ctx = context;
  if (ctx.state !== 'running') {
    // Without a click the promise may never settle — do not wait for it long.
    await Promise.race([
      ctx.resume().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 400)),
    ]);
  }
  const running = ctx.state === 'running';
  setState({ status: running ? 'ready' : 'blocked' });
  return running ? ctx : null;
}

function playTones(ctx: AudioContext, out: AudioNode, tones: Array<[start: number, freq: number, length: number]>): void {
  for (const [start, freq, length] of tones) {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'square'; // cuts through shop noise better than a sine
    osc.frequency.value = freq;
    env.gain.value = 0.5;
    osc.connect(env);
    env.connect(out);
    osc.start(ctx.currentTime + start);
    osc.stop(ctx.currentTime + start + length);
  }
}

function output(ctx: AudioContext, level = 1): AudioNode {
  const gain = ctx.createGain();
  gain.gain.value = state.volume * level;
  gain.connect(ctx.destination);
  return gain;
}

function playAlarm(ctx: AudioContext): void {
  // The Test button during a ring must not put two alarms on top of each other.
  if (ctx.currentTime < busyUntil) return;
  busyUntil = ctx.currentTime + 2;
  const out = output(ctx);
  if (alarmFile) {
    const source = ctx.createBufferSource();
    source.buffer = alarmFile;
    source.connect(out);
    source.start();
    return;
  }
  playTones(ctx, out, [0, 0.3, 0.6, 1.1, 1.4, 1.7].map((t, i) => [t, i % 3 === 2 ? 1568 : 1175, 0.2]));
  void loadAlarmFile(ctx);
}

/** One round of the alarm. True when THIS tab played it. */
export async function ringAlarm(): Promise<boolean> {
  if (!state.enabled) return false;
  const ctx = await ready();
  if (!ctx || !(await turn.take())) return false;
  playAlarm(ctx);
  return true;
}

/** A short chime for the other notices (complaint, rider problem …). */
export async function playNotice(): Promise<void> {
  if (!state.enabled) return;
  const ctx = await ready();
  if (!ctx || !(await turn.take())) return;
  playTones(ctx, output(ctx, 0.5), [[0, 880, 0.12], [0.16, 1175, 0.18]]);
}

/** The Test button: plays here and now, also while the sound is switched off. */
export async function testSound(): Promise<boolean> {
  const ctx = await ready();
  if (!ctx) return false;
  // The real sound if it comes quickly, else the built-in tone.
  await Promise.race([loadAlarmFile(ctx), new Promise((resolve) => setTimeout(resolve, 1000))]);
  playAlarm(ctx);
  return true;
}

function savePrefs(patch: Partial<SoundState>): void {
  setState(patch);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled: state.enabled, volume: state.volume }));
  } catch {
    /* kept for this tab only */
  }
  if (!state.enabled) turn.release();
}

export const setSoundEnabled = (enabled: boolean): void => savePrefs({ enabled });
export const setSoundVolume = (volume: number): void =>
  savePrefs({ volume: Math.min(1, Math.max(MIN_VOLUME, volume)) });

/**
 * While an admin is signed in: check whether the browser lets us play, fetch
 * the file, and use the first click or key press anywhere on the page to
 * unlock the sound. `click` / `keyup`, not `pointerdown`: the "Turn on sound"
 * bar would otherwise vanish under the finger before its own click arrives.
 */
export function startAlarmSound(): () => void {
  const wake = () => {
    if (state.status !== 'ready') void ready();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) setState(readPrefs());
  };
  const release = () => turn.release();
  const gestures = ['click', 'keyup', 'touchend'] as const;
  gestures.forEach((ev) => document.addEventListener(ev, wake));
  window.addEventListener('storage', onStorage);
  window.addEventListener('pagehide', release);
  void ready();
  if (context) void loadAlarmFile(context);
  return () => {
    gestures.forEach((ev) => document.removeEventListener(ev, wake));
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pagehide', release);
    release();
  };
}
