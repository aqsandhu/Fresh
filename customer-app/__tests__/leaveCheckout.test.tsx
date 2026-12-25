// Point 6 of the owner's list: "View order" did nothing. Checkout lies ON TOP
// of the tabs, and a plain navigate('Main') put a second copy of the tabs over
// it, which the emptied checkout then closed again. These run the REAL
// navigators, wired like AppNavigator, not a mocked navigate().
import React from 'react';
import { Text } from 'react-native';
import { render, act } from '@testing-library/react-native';
import { NavigationContainer, useRoute } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { navigationRef, navigateRoot, openOrder, openShop, whenNavigationReady } from '@/navigation/navigationUtils';
import { openNotification } from '@/lib/openNotification';

const Page = () => {
  const route = useRoute();
  return <Text>{`${route.name} ${(route.params as { orderId?: string })?.orderId ?? ''}`.trim()}</Text>;
};
const stackOf = (names: string[]) => {
  const S = createNativeStackNavigator();
  return function Nested() {
    return (
      <S.Navigator>
        {names.map((n) => (
          <S.Screen key={n} name={n} component={Page} />
        ))}
      </S.Navigator>
    );
  };
};
const Orders = stackOf(['OrdersList', 'OrderDetail', 'TrackOrder', 'MyComplaints']);
const Shop = stackOf(['ProductsMain', 'Search']);
const Tab = createBottomTabNavigator();
const Tabs = () => (
  <Tab.Navigator>
    <Tab.Screen name="Home" component={Page} />
    <Tab.Screen name="Shop" component={Shop} />
    <Tab.Screen name="Cart" component={Page} />
    <Tab.Screen name="Orders" component={Orders} />
  </Tab.Navigator>
);
const Checkout = stackOf(['Checkout']);
const Root = createNativeStackNavigator();
const App = () => (
  <NavigationContainer ref={navigationRef}>
    <Root.Navigator>
      <Root.Screen name="Main" component={Tabs} />
      <Root.Screen name="Auth" component={Page} />
      <Root.Screen name="CartFlow" component={Checkout} />
    </Root.Navigator>
  </NavigationContainer>
);

/** Names from the root down to the page on screen. */
const path = () => {
  const names: string[] = [];
  let state: any = navigationRef.getRootState();
  while (state) {
    const route = state.routes[state.index ?? state.routes.length - 1];
    names.push(route.name);
    state = route.state;
  }
  return names.join('/');
};
const rootNames = () => navigationRef.getRootState().routes.map((r) => r.name);

async function atCheckout() {
  const s = render(<App />);
  await act(async () => navigateRoot('CartFlow', { screen: 'Checkout' }));
  expect(path()).toBe('CartFlow/Checkout');
  return s;
}

describe('leaving checkout after the order is placed', () => {
  it('View order: that order opens, checkout is gone, Back leads to the order list', async () => {
    const s = await atCheckout();
    await act(async () => openOrder('ord-1'));
    expect(path()).toBe('Main/Orders/TrackOrder');
    expect(rootNames()).toEqual(['Main']); // one set of tabs, not two
    expect(s.getByText('TrackOrder ord-1')).toBeTruthy();
    await act(async () => navigationRef.goBack());
    expect(path()).toBe('Main/Orders/OrdersList');
  });

  it('it works again for the next order', async () => {
    const s = await atCheckout();
    await act(async () => openOrder('ord-1'));
    await act(async () => navigateRoot('CartFlow', { screen: 'Checkout' }));
    await act(async () => openOrder('ord-2'));
    expect(path()).toBe('Main/Orders/TrackOrder');
    expect(s.getByText('TrackOrder ord-2')).toBeTruthy();
  });

  it('Continue shopping: the shop opens and checkout is gone', async () => {
    await atCheckout();
    await act(async () => openShop());
    expect(path()).toBe('Main/Shop/ProductsMain');
    expect(rootNames()).toEqual(['Main']);
  });
});

describe('a tapped notification opens the page it is about', () => {
  it.each([
    [{ orderId: 'o7' }, 'Main/Orders/TrackOrder'],
    [{ data: { order_id: 'o7' } }, 'Main/Orders/TrackOrder'],
    [{ screen: 'complaints', orderId: 'o7' }, 'Main/Orders/MyComplaints'],
    [{ actionUrl: '/support', orderId: 'o7' }, 'Main/Orders/MyComplaints'],
    [{ type: 'cart_reminder', screen: 'cart' }, 'Main/Cart'],
    [{ actionUrl: '/checkout' }, 'Main/Cart'],
  ])('%j', async (notification, expected) => {
    render(<App />);
    let opened = false;
    await act(async () => { opened = openNotification(notification); });
    expect(opened).toBe(true);
    expect(path()).toBe(expected);
  });

  it('plain news leaves the customer where they are', async () => {
    render(<App />);
    expect(openNotification({ type: 'promotion' } as object)).toBe(false);
    expect(path()).toBe('Main/Home');
  });

  it('a tap that started the app waits for the pages', async () => {
    jest.useFakeTimers();
    const ready = jest.spyOn(navigationRef, 'isReady').mockReturnValue(false);
    const go = jest.fn();
    whenNavigationReady(go);
    jest.advanceTimersByTime(1000);
    expect(go).not.toHaveBeenCalled();
    ready.mockReturnValue(true);
    jest.advanceTimersByTime(200);
    expect(go).toHaveBeenCalledTimes(1);
    ready.mockRestore();
    jest.useRealTimers();
  });
});
