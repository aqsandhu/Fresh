// The widget's tap against the REAL navigators: the post opens over the
// profile page (Back works), from any page, and a second tap shows the second post.
import React from 'react';
import { Linking, Text } from 'react-native';
import { act, render, waitFor } from '@testing-library/react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useArticleLinks } from '@/navigation/widgetHooks';
import { navigateRoot, navigationRef } from '@/navigation/navigationUtils';

jest.mock('@/lib/appWidget', () => ({}));

const Root = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();
const Profile = createNativeStackNavigator();
const Page = () => <Text>page</Text>;
const ProfileTab = () => (
  <Profile.Navigator id={undefined}>
    <Profile.Screen name="ProfileMain" component={Page} />
    <Profile.Screen name="Article" component={Page} />
  </Profile.Navigator>
);
const Main = () => (
  <Tabs.Navigator id={undefined}>
    <Tabs.Screen name="Home" component={Page} />
    <Tabs.Screen name="Profile" component={ProfileTab} />
  </Tabs.Navigator>
);
const App = () => {
  useArticleLinks(true);
  return (
    <Root.Navigator id={undefined}>
      <Root.Screen name="Main" component={Main} />
      <Root.Screen name="CartFlow" component={Page} />
    </Root.Navigator>
  );
};

it('opens the post over the profile page, over a checkout too, and then the next post', async () => {
  // Android tells every listener; the navigation library has one of its own.
  const listeners: ((e: { url: string }) => void)[] = [];
  const tap = (e: { url: string }) => listeners.forEach((l) => l(e));
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
  jest.spyOn(Linking, 'addEventListener').mockImplementation(((_: string, cb: typeof tap) => { listeners.push(cb); return { remove: jest.fn() }; }) as never);
  render(<NavigationContainer ref={navigationRef}><App /></NavigationContainer>);
  await waitFor(() => expect(navigationRef.getCurrentRoute()?.name).toBe('Home'));

  const open = (slug: string) => waitFor(() => expect(navigationRef.getCurrentRoute()).toMatchObject({ name: 'Article', params: { slug } }));

  act(() => tap({ url: 'freshbazar://article/first' }));
  await open('first');
  act(() => tap({ url: 'freshbazar://article/second' }));
  await open('second');

  act(() => navigateRoot('CartFlow'));
  act(() => tap({ url: 'freshbazar://article/third' }));
  await open('third');

  // Back leads to the profile page, not out of the app.
  for (let i = 0; i < 4 && navigationRef.getCurrentRoute()?.name === 'Article'; i++) act(() => navigationRef.goBack());
  expect(navigationRef.getCurrentRoute()?.name).toBe('ProfileMain');
});
