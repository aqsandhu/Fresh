/* eslint-disable no-undef */

// Native secure storage — no real keychain in tests.
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

// AsyncStorage official jest mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// Safe-area context — lightweight inline mock (the package's bundled jest mock
// path isn't present in this version), provides SafeAreaView/insets/etc.
jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const { View } = require('react-native');
  const inset = { top: 0, right: 0, bottom: 0, left: 0 };
  const frame = { x: 0, y: 0, width: 390, height: 844 };
  return {
    SafeAreaProvider: ({ children }) => React.createElement(React.Fragment, null, children),
    SafeAreaView: ({ children, ...props }) => React.createElement(View, props, children),
    SafeAreaInsetsContext: {
      Consumer: ({ children }) => children(inset),
      Provider: ({ children }) => children,
    },
    useSafeAreaInsets: () => inset,
    useSafeAreaFrame: () => frame,
    initialWindowMetrics: { frame, insets: inset },
  };
});

// Toast is a no-op in tests.
jest.mock('react-native-toast-message', () => 'Toast');

// No unit test may reach the network. An un-mocked request used to go out for
// real (e.g. the login screen's brand logo), hang until the API timeout and
// keep the jest worker alive after the tests ("worker failed to exit"). Now it
// fails at once and says which call needs a mock.
const testNetworkError = (what) =>
  Object.assign(new Error(`Unit tests must not reach the network (${what}). Mock the service.`), { code: 'ERR_TEST_NETWORK' });
require('axios').defaults.adapter = (config) =>
  Promise.reject(testNetworkError(`${(config.method || 'get').toUpperCase()} ${config.url}`));
global.fetch = jest.fn((url) => Promise.reject(testNetworkError(`fetch ${url}`)));

// findBy* / waitFor give up after 1 s by default. With every workspace under
// test at once (CI) a screen can take longer to settle — wait up to 5 s; a
// test that passes is not slowed down.
const { configure } = require('@testing-library/react-native');
configure({ asyncUtilTimeout: 5000 });
