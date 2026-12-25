// One checkout = one order in the app: the phone half of
// packages/shared-types/src/placeOrderOnce.ts (AsyncStorage + our API client).
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { checkoutLines, type CheckoutOrder, type CheckoutReply, type CheckoutStorage } from '@freshbazar/shared-types';
import type { AxiosRequestConfig } from 'axios';
import apiClient from '@services/api';
import { formatCurrency } from '@utils/helpers';

export const LOOKUP_TIMEOUT_MS = 8000;

export const phoneCheckoutStorage: CheckoutStorage = {
  getItem: (key) => AsyncStorage.getItem(key),
  setItem: (key, value) => AsyncStorage.setItem(key, value),
  removeItem: (key) => AsyncStorage.removeItem(key),
};

/** POST /orders. Any 2xx answer means the order exists. */
export async function sendOrder(body: Record<string, string>): Promise<CheckoutReply> {
  const res = await apiClient.post('/orders', body);
  const data = (res.data?.data || res.data) as CheckoutReply & CheckoutReply['order'];
  return { ...data, order: data?.order || data };
}

/** What became of this checkout? null = nothing was placed. */
export async function lookupCheckout(path: '/orders' | '/atta-requests', checkoutId: string): Promise<CheckoutReply | null> {
  // _netRetried: placeOrderOnce repeats the question itself (see services/api.ts).
  const config = { timeout: LOOKUP_TIMEOUT_MS, _netRetried: true } as AxiosRequestConfig;
  const res = await apiClient.get(`${path}/checkout/${checkoutId}`, config);
  const data = res.data?.data as CheckoutReply | undefined;
  return data?.order ? data : null;
}

export const lookupOrder = (checkoutId: string) => lookupCheckout('/orders', checkoutId);

/** An earlier press did go through and the cart is different now: the customer decides, we never guess. */
export function askPlaceAnother(previous: CheckoutOrder): Promise<boolean> {
  const total = Number(previous.total_amount);
  return new Promise((resolve) => {
    Alert.alert(
      'Your earlier order was already placed',
      `Order #${previous.order_number ?? ''}${Number.isFinite(total) ? ` (${formatCurrency(total)})` : ''} went through. Do you want to place this order as well?`,
      [
        { text: 'See that order', onPress: () => resolve(false) },
        { text: 'Place this too', onPress: () => resolve(true) },
      ],
      { cancelable: false }
    );
  });
}

export { checkoutLines };
