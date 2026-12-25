// The home-screen widget's content on the phone: the chosen city's text only,
// no ended offer, a background fetch that is not wasteful — and an automatic
// "add widget?" question that can never become a nuisance.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import {
  getCachedWidgetConfig, loadWidgetConfig, markWidgetPlaced, offerWidget, refreshWidgetConfig, shouldOfferWidget, WIDGET_DEFAULTS,
} from '@/lib/appWidget';
import { setSelectedCity } from '@/lib/cityStorage';

const mockPin = { supported: true, request: jest.fn((_cls: string) => true) };
jest.mock('../modules/widget-pin', () => ({
  isWidgetPinSupported: () => mockPin.supported,
  requestWidgetPin: (c: string) => mockPin.request(c),
}));
const mockLib = { placed: [] as unknown[], update: jest.fn(async (_o: unknown) => undefined) };
jest.mock('react-native-android-widget', () => ({
  getWidgetInfo: async () => mockLib.placed,
  requestWidgetUpdate: (o: unknown) => mockLib.update(o),
  FlexWidget: () => null,
  TextWidget: () => null,
}));

const DAY = 86_400_000;
const NOW = new Date('2026-12-25T08:00:00Z').getTime();
let now = NOW;
const answer = (data: unknown, ok = true) => (global.fetch as jest.Mock).mockResolvedValueOnce({ ok, status: ok ? 200 : 500, json: async () => ({ data }) });
const offer = (ends_on: string | null) => ({
  enabled: true, title: 'Test', message: '', message_ur: 'آزمائشی پیشکش', button_text: 'Dekhen', link: { slug: 'test-offer', title: 'T', kind: 'offer', ends_on },
});

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  (global.fetch as jest.Mock).mockReset().mockRejectedValue(new Error('offline'));
  now = NOW;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
  mockPin.supported = true;
  mockLib.placed = [];
  await setSelectedCity({ id: 'c1', name: 'Gujrat' });
});

describe('content', () => {
  it('asks for the chosen city and keeps the link and its last day', async () => {
    answer(offer('2026-12-26'));
    const c = await refreshWidgetConfig();
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toMatch(/\/site-settings\/app-widget\?city_id=c1$/);
    expect(c).toEqual({ enabled: true, title: 'Test', message: '', messageUr: 'آزمائشی پیشکش', buttonText: 'Dekhen', link: { slug: 'test-offer', title: 'T', endsOn: '2026-12-26' } });
    expect(await getCachedWidgetConfig()).toEqual(c);
    expect(mockLib.update).toHaveBeenCalledTimes(1);
  });

  it('after the last day the offer is gone even without internet; on the last day it still shows', async () => {
    answer(offer('2026-12-26'));
    await refreshWidgetConfig();
    now = new Date('2026-12-26T18:59:00Z').getTime(); // 23:59 in Pakistan on the last day
    expect((await getCachedWidgetConfig()).link?.slug).toBe('test-offer');
    now = new Date('2026-12-26T19:01:00Z').getTime(); // 00:01 the next day
    expect(await loadWidgetConfig()).toEqual(WIDGET_DEFAULTS);
  });

  it('another city never sees the old city’s offer, also offline', async () => {
    answer(offer(null));
    await refreshWidgetConfig();
    await setSelectedCity({ id: 'c2', name: 'Lahore' });
    expect(await loadWidgetConfig()).toEqual(WIDGET_DEFAULTS);
  });

  it('in the background it asks the server only every few hours, and keeps the old text when that fails', async () => {
    answer(offer(null));
    await loadWidgetConfig();
    now += 30 * 60_000;
    await loadWidgetConfig();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    now += 3 * 3_600_000;
    answer(null, false);
    expect((await loadWidgetConfig()).title).toBe('Test');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('nothing written at all shows the plain brand text, which promises no price or free delivery', async () => {
    answer({ enabled: true, title: '', message: '', message_ur: '', link: null });
    expect(await refreshWidgetConfig()).toEqual(WIDGET_DEFAULTS);
    expect(JSON.stringify(WIDGET_DEFAULTS)).not.toMatch(/free|Rs|\d/i);
  });
});

describe('the automatic question', () => {
  it('comes once, a second time only after two weeks, and then never again', async () => {
    expect(await shouldOfferWidget()).toBe(true);
    expect(await offerWidget()).toBe('pinned');
    expect(mockPin.request).toHaveBeenCalledWith('com.freshbazar.customer.widget.FreshBazar');
    expect(await shouldOfferWidget()).toBe(false);
    now += 13 * DAY;
    expect(await shouldOfferWidget()).toBe(false);
    now += 2 * DAY;
    expect(await shouldOfferWidget()).toBe(true);
    await offerWidget();
    now += 365 * DAY;
    expect(await shouldOfferWidget()).toBe(false);
  });

  it('never comes to someone who has the widget, or had it and removed it', async () => {
    mockLib.placed = [{}];
    expect(await shouldOfferWidget()).toBe(false);
    mockLib.placed = [];
    expect(await shouldOfferWidget()).toBe(false);
  });

  it('never comes after the widget was added by hand', async () => {
    await markWidgetPlaced();
    expect(await shouldOfferWidget()).toBe(false);
  });

  it('never comes when the office switched the widget off, the launcher cannot do it, or on an iPhone', async () => {
    answer({ ...offer(null), enabled: false });
    await refreshWidgetConfig();
    expect(await shouldOfferWidget()).toBe(false);
    await AsyncStorage.removeItem('fb_app_widget_v2');
    mockPin.supported = false;
    expect(await shouldOfferWidget()).toBe(false);
    mockPin.supported = true;
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
    expect(await shouldOfferWidget()).toBe(false);
  });
});
