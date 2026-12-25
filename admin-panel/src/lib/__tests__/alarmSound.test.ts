// The alarm's sound: the file, the built-in tone when it is missing, a browser
// that blocks sound, on/off + volume per computer, and one ringing tab only.
type Sound = typeof import('@/lib/alarmSound');

let store: Record<string, string>;
/** What was played, over all "tabs". */
let played: Array<{ tab: number; kind: 'file' | 'tone'; volume: number }>;
let allowed: boolean;
const fetchMock = global.fetch as jest.Mock;

class FakeContext {
  static made = 0;
  tab = (FakeContext.made += 1);
  state = 'suspended';
  currentTime = 0;
  destination = {};
  onstatechange: (() => void) | null = null;
  volume = 0;
  resume() {
    if (!allowed) return new Promise<void>(() => undefined); // what Chrome does
    this.state = 'running';
    this.onstatechange?.();
    return Promise.resolve();
  }
  createGain() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const ctx = this;
    return { gain: { set value(v: number) { ctx.volume = v; }, get value() { return ctx.volume; } }, connect: jest.fn() };
  }
  createBufferSource() {
    return { buffer: null, connect: jest.fn(), start: () => played.push({ tab: this.tab, kind: 'file', volume: this.volume }) };
  }
  createOscillator() {
    return { frequency: { value: 0 }, type: '', connect: jest.fn(), stop: jest.fn(), start: () => played.push({ tab: this.tab, kind: 'tone', volume: this.volume }) };
  }
  decodeAudioData = async () => ({ duration: 2.2 });
}

/** A new tab (or a reloaded page): the module starts from nothing. */
function openTab(): Sound {
  let mod!: Sound;
  jest.isolateModules(() => { mod = require('@/lib/alarmSound'); });
  return mod;
}
const tick = (ms: number) => jest.advanceTimersByTimeAsync(ms);
/** Start a call and let its internal waits pass. */
async function run<T>(call: Promise<T>): Promise<T> {
  await tick(1500);
  return call;
}

beforeEach(() => {
  jest.useFakeTimers();
  store = {};
  played = [];
  allowed = true;
  FakeContext.made = 0;
  (localStorage.getItem as jest.Mock).mockImplementation((k: string) => store[k] ?? null);
  (localStorage.setItem as jest.Mock).mockImplementation((k: string, v: string) => { store[k] = v; });
  (localStorage.removeItem as jest.Mock).mockImplementation((k: string) => { delete store[k]; });
  (global as unknown as { AudioContext: unknown }).AudioContext = FakeContext;
  fetchMock.mockReset().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
});
afterEach(() => {
  jest.useRealTimers();
  delete (global as unknown as { AudioContext?: unknown }).AudioContext;
});

it('plays the sound file, loaded beforehand so that it also works offline', async () => {
  const tab = openTab();
  const stop = tab.startAlarmSound();
  await tick(0);
  expect(fetchMock).toHaveBeenCalledWith('/sounds/new-order.wav');
  fetchMock.mockRejectedValue(new Error('offline'));
  expect(await run(tab.ringAlarm())).toBe(true);
  expect(played).toEqual([{ tab: 1, kind: 'file', volume: 1 }]);
  stop();
});

it('a missing file: the built-in tone rings instead', async () => {
  fetchMock.mockResolvedValue({ ok: false });
  const tab = openTab();
  const stop = tab.startAlarmSound();
  expect(await run(tab.ringAlarm())).toBe(true);
  expect(played.length).toBeGreaterThan(3);
  expect(played.every((p) => p.kind === 'tone')).toBe(true);
  stop();
});

it('blocked by the browser: says so, and the first click anywhere turns it on', async () => {
  allowed = false;
  const tab = openTab();
  const changed = jest.fn();
  tab.subscribeSound(changed);
  const stop = tab.startAlarmSound();
  expect(tab.getSoundState().status).toBe('checking');
  await tick(500);
  expect(tab.getSoundState().status).toBe('blocked');
  expect(changed).toHaveBeenCalled();
  expect(await run(tab.ringAlarm())).toBe(false);
  expect(await run(tab.testSound())).toBe(false);
  expect(played).toEqual([]);
  allowed = true; // a click gives the page the right to play
  document.body.click();
  await tick(0);
  expect(tab.getSoundState().status).toBe('ready');
  expect(await run(tab.ringAlarm())).toBe(true);
  stop();
});

it('a browser without sound counts as blocked', async () => {
  delete (global as unknown as { AudioContext?: unknown }).AudioContext;
  const tab = openTab();
  expect(await tab.ringAlarm()).toBe(false);
  expect(tab.getSoundState().status).toBe('blocked');
});

it('off, volume and test; remembered on this computer', async () => {
  const tab = openTab();
  const stop = tab.startAlarmSound();
  tab.setSoundVolume(0.5);
  tab.setSoundEnabled(false);
  expect(await run(tab.ringAlarm())).toBe(false);
  await run(tab.playNotice());
  expect(played).toEqual([]);
  expect(await run(tab.testSound())).toBe(true); // Test always plays
  expect(played).toEqual([{ tab: 1, kind: 'file', volume: 0.5 }]);
  stop();
  const afterReload = openTab();
  expect(afterReload.getSoundState()).toMatchObject({ enabled: false, volume: 0.5 });
  afterReload.setSoundVolume(0);
  expect(afterReload.getSoundState().volume).toBe(afterReload.MIN_VOLUME); // "on" is never inaudible
  store['freshbazar-admin-sound'] = 'broken';
  expect(openTab().getSoundState()).toMatchObject({ enabled: true, volume: 1 });
});

it('switching it off in one tab switches it off in the others', () => {
  const [a, b] = [openTab(), openTab()];
  const stop = b.startAlarmSound();
  a.setSoundEnabled(false);
  window.dispatchEvent(new StorageEvent('storage', { key: 'freshbazar-admin-sound' }));
  expect(b.getSoundState().enabled).toBe(false);
  stop();
});

it('other notices get a short chime at half the volume', async () => {
  const tab = openTab();
  await run(tab.playNotice());
  expect(played.map((p) => p.kind)).toEqual(['tone', 'tone']);
});

describe('several tabs on one computer', () => {
  const ringAll = async (tabs: Sound[]) => {
    const all = Promise.all(tabs.map((t) => t.ringAlarm()));
    await tick(200);
    return all;
  };

  it('only one rings, and it stays the same one', async () => {
    const tabs = [openTab(), openTab(), openTab()];
    for (let round = 0; round < 4; round += 1) {
      const rang = await ringAll(tabs);
      expect(rang.filter(Boolean)).toHaveLength(1);
      await tick(4800);
    }
    expect(new Set(played.map((p) => p.tab)).size).toBe(1);
  });

  it('the ringing tab is closed: another takes over at once', async () => {
    const [a, b] = [openTab(), openTab()];
    const stopA = a.startAlarmSound();
    await run(a.ringAlarm());
    expect(await run(b.ringAlarm())).toBe(false);
    window.dispatchEvent(new Event('pagehide'));
    stopA();
    expect(await run(b.ringAlarm())).toBe(true);
  });

  it('the ringing tab crashed: another takes over within 15 seconds', async () => {
    const [a, b] = [openTab(), openTab()];
    await run(a.ringAlarm());
    await tick(13_000);
    expect(await run(b.ringAlarm())).toBe(true);
  });

  it('a tab the browser keeps silent does not take the turn from one that can play', async () => {
    const silent = openTab();
    allowed = false;
    await run(silent.ringAlarm());
    allowed = true;
    const loud = openTab();
    expect(await run(loud.ringAlarm())).toBe(true);
  });

  it('storage blocked: it rings all the same', async () => {
    (localStorage.setItem as jest.Mock).mockImplementation(() => { throw new Error('denied'); });
    expect(await run(openTab().ringAlarm())).toBe(true);
  });
});
