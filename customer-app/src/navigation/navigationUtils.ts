import { StackActions, createNavigationContainerRef } from '@react-navigation/native';

export const navigationRef = createNavigationContainerRef();

/**
 * Navigate from outside a screen (drawers, the chat widget, notifications).
 * The root navigator has no typed param list, so TypeScript cannot check the
 * route names here — React Navigation checks them at run time.
 */
export function navigateRoot(name: string, params?: object): void {
  // The tabs ("Main") lie under checkout and sign-in. A plain navigate puts a
  // SECOND copy of them on top instead of going back to the first one.
  if (name === 'Main' && navigationRef.getRootState()?.routes.some((r) => r.name === 'Main')) {
    navigationRef.dispatch(StackActions.popTo(name, params));
    return;
  }
  const nav = navigationRef as unknown as { navigate: (screen: string, params?: object) => void };
  nav.navigate(name, params);
}

/**
 * Run `go` as soon as pages can be opened. A tap on a notification can start
 * the app: the pages come a moment later (saved city and session are read first).
 */
export function whenNavigationReady(go: () => void, patienceMs = 20000): void {
  if (navigationRef.isReady()) {
    go();
    return;
  }
  const started = Date.now();
  const timer = setInterval(() => {
    if (navigationRef.isReady()) {
      clearInterval(timer);
      go();
    } else if (Date.now() - started > patienceMs) {
      clearInterval(timer);
    }
  }, 150);
}

/** Leave whatever is open and show this order, with the order list behind it. */
export function openOrder(orderId: string): void {
  navigateRoot('Main', {
    screen: 'Orders',
    params: { screen: 'TrackOrder', params: { orderId }, initial: false },
  });
}

/** Leave whatever is open and show the shop. */
export function openShop(): void {
  navigateRoot('Main', { screen: 'Shop', params: { screen: 'ProductsMain' } });
}

let _pendingRedirect: string | null = null;

export function setPendingRedirect(tabName: string | null) {
  _pendingRedirect = tabName;
}

export function getPendingRedirect(): string | null {
  return _pendingRedirect;
}

export function clearPendingRedirect() {
  _pendingRedirect = null;
}

export function getCurrentTabName(): string | null {
  try {
    const state = navigationRef.getRootState();
    if (!state) return null;
    // Check if user is currently in CartFlow
    const activeIndex = state.index ?? 0;
    const activeRoute = state.routes[activeIndex];
    if (activeRoute?.name === 'CartFlow') {
      return 'CartFlow';
    }
    // Otherwise return current tab name
    const mainRoute = state.routes?.find((r) => r.name === 'Main');
    const tabState = mainRoute?.state;
    if (tabState) {
      const idx = tabState.index ?? 0;
      return tabState.routes?.[idx]?.name ?? null;
    }
  } catch {}
  return null;
}
