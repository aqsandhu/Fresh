import { useEffect, useRef } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { offerWidget, refreshWidgetConfig, shouldOfferWidget } from '@/lib/appWidget';
import { slugFromAppUrl } from '@/lib/articleLinks';
import { getCurrentTabName, navigateRoot, navigationRef } from './navigationUtils';

/**
 * Opens the post a tap on the home-screen widget asks for, whether the app was
 * closed or already open. Before a city is chosen the link waits.
 */
export function useArticleLinks(cityChosen: boolean): void {
  const waiting = useRef<string | null>(null);
  const ready = useRef(cityChosen);
  ready.current = cityChosen;

  const openWaiting = useRef(() => {
    if (!waiting.current || !ready.current || !navigationRef.isReady()) return;
    const slug = waiting.current;
    waiting.current = null;
    // initial: false keeps the profile page underneath, so Back works.
    navigateRoot('Main', { screen: 'Profile', params: { screen: 'Article', params: { slug }, initial: false } });
  }).current;

  useEffect(() => {
    const take = (url: string | null) => {
      const slug = slugFromAppUrl(url);
      if (!slug) return;
      waiting.current = slug;
      openWaiting();
    };
    Linking.getInitialURL().then(take).catch(() => {});
    const sub = Linking.addEventListener('url', (e) => take(e.url));
    return () => sub.remove();
  }, [openWaiting]);

  useEffect(() => {
    if (!cityChosen) return undefined;
    // The first screens are still mounting in this pass.
    const t = setTimeout(openWaiting, 300);
    return () => clearTimeout(t);
  }, [cityChosen, openWaiting]);
}

const FIRST_LOOK_MS = 6_000;
const LOOK_AGAIN_MS = 10_000;
const LOOKS = 12;

/**
 * Keeps the home-screen widget's content in line with the chosen city, and
 * offers the widget by itself: Android's own "add to home screen?" question,
 * after the customer has seen the home page for a moment — never over a
 * checkout or another page. Rules on how often: lib/appWidget.ts.
 */
export function useHomeWidget(cityId: string | null): void {
  useEffect(() => {
    if (!cityId || Platform.OS !== 'android') return undefined;
    let stopped = false;
    let looks = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      if (stopped) return;
      looks += 1;
      if (AppState.currentState !== 'active' || (getCurrentTabName() ?? 'Home') !== 'Home') {
        if (looks < LOOKS) timer = setTimeout(look, LOOK_AGAIN_MS);
        return;
      }
      if ((await shouldOfferWidget()) && !stopped) await offerWidget();
    };
    refreshWidgetConfig()
      .catch(() => {})
      .finally(() => {
        if (!stopped) timer = setTimeout(() => look().catch(() => {}), FIRST_LOOK_MS);
      });
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [cityId]);
}
