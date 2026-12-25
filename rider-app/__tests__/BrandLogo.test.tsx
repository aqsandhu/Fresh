// The logo on the sign-in page: something clear at every moment — the one that
// ships with the app until the office's own is really there, and when it fails.
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockGet = jest.fn();
jest.mock('../src/services/api', () => ({ __esModule: true, default: { get: (u: string) => mockGet(u) } }));

import { BrandLogo } from '../src/components/BrandLogo';

const show = async () => {
  render(<BrandLogo height={80} />);
  await act(async () => undefined);
};
const loaded = (width: number, height: number) =>
  fireEvent(screen.getByTestId('brand-logo-remote'), 'load', { nativeEvent: { source: { width, height } } });
const boxWidth = () => (StyleSheet.flatten(screen.getByTestId('brand-logo-remote').parent?.parent?.props.style) as { width: number }).width;

it('no signal: the bundled logo — and the real one is asked for again next time', async () => {
  mockGet.mockRejectedValueOnce(new Error('offline'));
  await show();
  expect(screen.getByTestId('brand-logo-bundled')).toBeTruthy();
  expect(screen.queryByTestId('brand-logo-remote')).toBeNull();
  screen.unmount();
  mockGet.mockResolvedValueOnce({ data: { logoUrl: 'https://cdn/logo.png' } });
  await show();
  expect(screen.getByTestId('brand-logo-remote')).toBeTruthy();
  expect(mockGet).toHaveBeenCalledTimes(2);
});

it('bundled until the picture has loaded, then the real one with room for its shape', async () => {
  await show();
  expect(screen.getByTestId('brand-logo-bundled')).toBeTruthy();
  loaded(600, 300);
  expect(screen.queryByTestId('brand-logo-bundled')).toBeNull();
  expect(boxWidth()).toBe(160);
  loaded(2000, 100); // very long: not wider than the page allows
  expect(boxWidth()).toBe(80 * 2.8);
  loaded(100, 300); // upright
  expect(boxWidth()).toBe(80);
});

it('a broken picture: back to the bundled logo', async () => {
  await show();
  fireEvent(screen.getByTestId('brand-logo-remote'), 'error', {});
  expect(screen.getByTestId('brand-logo-bundled')).toBeTruthy();
  expect(screen.queryByTestId('brand-logo-remote')).toBeNull();
});
