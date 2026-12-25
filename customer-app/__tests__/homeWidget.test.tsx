// The drawn widget, its background handler, the tap that opens a post, and
// when the app offers the widget by itself.
import { AppState, Linking, Platform } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { FreshBazarWidget } from '@/widgets/FreshBazarWidget';
import { widgetTaskHandler } from '@/widgets/widgetTaskHandler';
import { useArticleLinks, useHomeWidget } from '@/navigation/widgetHooks';
import { slugFromAppUrl, slugFromHref } from '@/lib/articleLinks';
import appJson from '../app.json';

const base = { enabled: true, title: 'T', message: 'm', messageUr: 'م', buttonText: '', link: null };
const mockWidget = {
  getCachedWidgetConfig: jest.fn(async () => base),
  loadWidgetConfig: jest.fn(async () => ({ ...base, title: 'fresh' })),
  refreshWidgetConfig: jest.fn(async () => base),
  markWidgetPlaced: jest.fn(async () => undefined),
  shouldOfferWidget: jest.fn(async () => true),
  offerWidget: jest.fn(async () => 'pinned'),
};
jest.mock('@/lib/appWidget', () => new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (mockWidget as any)[k](...a) }));
jest.mock('react-native-android-widget', () => ({ FlexWidget: 'FlexWidget', TextWidget: 'TextWidget' }));
const mockNav = { ready: true, tab: 'Home', go: jest.fn() };
jest.mock('@/navigation/navigationUtils', () => ({
  navigationRef: { isReady: () => mockNav.ready },
  navigateRoot: (...a: unknown[]) => mockNav.go(...a),
  getCurrentTabName: () => mockNav.tab,
}));

const words = (el: any): string[] => {
  if (!el || typeof el !== 'object') return [];
  if (Array.isArray(el)) return el.flatMap(words);
  return [...(el.props?.text ? [el.props.text] : []), ...words(el.props?.children)];
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  Object.assign(mockNav, { ready: true, tab: 'Home' });
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active', writable: true });
});
afterEach(() => jest.useRealTimers());

describe('drawing', () => {
  it('with a post: a tap opens its page; without: the app', () => {
    const withLink = FreshBazarWidget({ config: { ...base, link: { slug: 'test-offer', title: '', endsOn: null } } }) as any;
    expect(withLink.props).toMatchObject({ clickAction: 'OPEN_URI', clickActionData: { uri: 'freshbazar://article/test-offer' } });
    expect(words(withLink)).toContain('تفصیل دیکھیں');
    const plain = FreshBazarWidget({ config: { ...base, message: '' } }) as any;
    expect(plain.props.clickAction).toBe('OPEN_APP');
    expect(words(plain)).toEqual(['🥬', 'T', 'م', 'Shop Now']);
  });

  it('the address scheme is the one the app registers', () => {
    expect(appJson.expo.scheme).toBe('freshbazar');
    expect(slugFromAppUrl('freshbazar://article/test-offer')).toBe('test-offer');
    for (const bad of [null, '', 'freshbazar://article/', 'freshbazar://article/../x', 'freshbazar://article/a?x=1', 'https://evil.test/article/a', 'freshbazar://checkout/a']) {
      expect(slugFromAppUrl(bad)).toBeNull();
    }
    expect(slugFromHref('/blog/eid')).toBe('eid');
    expect(slugFromHref('https://www.freshbazar.pk/blog/eid')).toBe('eid');
    expect(slugFromHref('https://freshbazar.pk.evil.test/blog/eid')).toBeNull();
  });

  it('the periodic update draws fresh content; a placed widget is remembered', async () => {
    const renderWidget = jest.fn();
    await widgetTaskHandler({ widgetAction: 'WIDGET_UPDATE', renderWidget } as any);
    expect(renderWidget.mock.calls[0][0].props.config.title).toBe('fresh');
    renderWidget.mockClear();
    await widgetTaskHandler({ widgetAction: 'WIDGET_ADDED', renderWidget } as any);
    expect(renderWidget).toHaveBeenCalledTimes(2);
    expect(mockWidget.markWidgetPlaced).toHaveBeenCalled();
  });
});

describe('a tap on the widget', () => {
  const target = ['Main', { screen: 'Profile', params: { screen: 'Article', params: { slug: 'test-offer' }, initial: false } }];
  let onUrl: (e: { url: string }) => void = () => undefined;
  beforeEach(() => {
    jest.spyOn(Linking, 'addEventListener').mockImplementation(((_: string, cb: typeof onUrl) => { onUrl = cb; return { remove: jest.fn() }; }) as any);
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
  });

  it('opens the post when the app was closed, but only after a city is chosen', async () => {
    (Linking.getInitialURL as jest.Mock).mockResolvedValue('freshbazar://article/test-offer');
    const { rerender } = renderHook(({ ok }: { ok: boolean }) => useArticleLinks(ok), { initialProps: { ok: false } });
    await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
    expect(mockNav.go).not.toHaveBeenCalled();
    rerender({ ok: true });
    await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
    expect(mockNav.go.mock.calls).toEqual([target]);
  });

  it('opens it while the app is open, every time; another app’s address does nothing', async () => {
    renderHook(() => useArticleLinks(true));
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });
    act(() => { onUrl({ url: 'freshbazar://article/test-offer' }); onUrl({ url: 'freshbazar://other/x' }); onUrl({ url: 'freshbazar://article/test-offer' }); });
    expect(mockNav.go.mock.calls).toEqual([target, target]);
  });
});

describe('the automatic question', () => {
  const run = async (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  it('waits until the home page has been open for a moment', async () => {
    renderHook(() => useHomeWidget('c1'));
    await run(3000);
    expect(mockWidget.offerWidget).not.toHaveBeenCalled();
    await run(4000);
    expect(mockWidget.offerWidget).toHaveBeenCalledTimes(1);
  });

  it('does not come over a checkout or in the background, but later on the home page', async () => {
    mockNav.tab = 'CartFlow';
    renderHook(() => useHomeWidget('c1'));
    await run(20_000);
    mockNav.tab = 'Home';
    AppState.currentState = 'background';
    await run(20_000);
    expect(mockWidget.offerWidget).not.toHaveBeenCalled();
    AppState.currentState = 'active';
    await run(20_000);
    expect(mockWidget.offerWidget).toHaveBeenCalledTimes(1);
  });

  it('no city, a refusal by the rules, or an iPhone: no question', async () => {
    renderHook(() => useHomeWidget(null));
    mockWidget.shouldOfferWidget.mockResolvedValueOnce(false);
    renderHook(() => useHomeWidget('c1'));
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
    renderHook(() => useHomeWidget('c1'));
    await run(300_000);
    expect(mockWidget.offerWidget).not.toHaveBeenCalled();
  });
});
