import { asCaughtError } from '@/lib/caughtError';
import { api } from './api';
import { placeOfficeOrder, type OfficeOrderResult } from '@/lib/officeOrder';
import { isQueued } from '@/lib/approvalQueue';
import type {
  WhatsAppOrderData,
  CustomerLookupResult,
  ApiResponse
} from '@/types';

export const whatsappService = {
  /** Look up an existing customer (+ saved addresses) by phone. */
  lookupCustomer: async (phone: string): Promise<CustomerLookupResult> => {
    const response = await api.get<ApiResponse<CustomerLookupResult>>(
      '/admin/customers/lookup',
      { phone }
    );
    const data = (response.data || {}) as Partial<CustomerLookupResult>;
    return { customer: data.customer ?? null, addresses: data.addresses ?? [] };
  },

  createOrder: async (data: WhatsAppOrderData): Promise<OfficeOrderResult> => {
    try {
      return await placeOfficeOrder('office-whatsapp', '/admin/whatsapp-orders', data);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      // Waiting for the city admin (J1) is not a failure — the page checks
      // isQueued() to clear the form instead of showing an error.
      if (isQueued(error)) throw error;
      console.error('Error creating WhatsApp order:', error);
      throw new Error(error?.response?.data?.message || (error as { unconfirmed?: boolean })?.unconfirmed && error.message || 'Failed to create WhatsApp order');
    }
  },

};
