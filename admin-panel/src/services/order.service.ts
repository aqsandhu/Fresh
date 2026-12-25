import { asCaughtError } from '@/lib/caughtError';
import { api, unwrap } from './api';
import { isQueued } from '@/lib/approvalQueue';
import { markOrdersSeen } from '@/lib/seenOrders';
import type { 
  Order, 
  OrderStatus,
  PaginatedResponse, 
  ApiResponse 
} from '@/types';

/** A status change and what it needs (lib/orderStatus.ts moveNeeds). */
export interface StatusChangeInput {
  status: OrderStatus;
  reasonCode?: string;
  reason?: string;
  riderId?: string;
  goodsReturned?: boolean;
}

export interface BulkStatusResult {
  updated: number;
  skipped: { id: string; orderNumber: string | null; status: string | null; reason: string }[];
  waiting: { id: string; orderNumber: string | null }[];
}

interface OrderFilters {
  goodsDue?: boolean;
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  riderId?: string;
  restaurant?: boolean;
}

export const orderService = {
  getOrders: async (filters: OrderFilters = {}): Promise<PaginatedResponse<Order>> => {
    try {
      const response = await api.get<ApiResponse<PaginatedResponse<Order>>>('/admin/orders', filters);
      return unwrap(response);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      console.error('Error fetching orders:', error);
      throw new Error(error?.response?.data?.message || 'Failed to fetch orders');
    }
  },

  getOrderById: async (id: string): Promise<Order> => {
    try {
      const response = await api.get<ApiResponse<Order>>(`/admin/orders/${id}`);
      const order = unwrap(response);
      markOrdersSeen([id]); // opened or printed: the new-order alarm stops for it
      return order;
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      console.error('Error fetching order:', error);
      throw new Error(error?.response?.data?.message || 'Failed to fetch order');
    }
  },

  /** Any allowed move in one go; `warning` is something staff should know (e.g. goods still with the rider). */
  updateOrderStatus: async (id: string, change: StatusChangeInput): Promise<{ order: Order; warning: string | null }> => {
    try {
      const response = await api.put<ApiResponse<Order & { warning?: string | null }>>(`/admin/orders/${id}/status`, change);
      const order = unwrap(response);
      markOrdersSeen([id]);
      return { order, warning: order?.warning ?? null };
    } catch (errorCaught: unknown) {
      if (isQueued(errorCaught)) throw errorCaught;
      const error = asCaughtError(errorCaught);
      throw new Error(error?.response?.data?.message || 'Failed to update order status');
    }
  },

  /** Resolves with `payWarning` when the rider has no per-order pay set (delivery recorded at Rs 0). */
  assignRider: async (orderId: string, riderId: string): Promise<{ order: Order; riderPay: number; payWarning: string | null }> => {
    try {
      const response = await api.put<ApiResponse<{ order: Order; riderPay: number; payWarning: string | null }>>(`/admin/orders/${orderId}/assign-rider`, {
        riderId,
      });
      return unwrap(response);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      console.error('Error assigning rider:', error);
      throw new Error(error?.response?.data?.message || 'Failed to assign rider');
    }
  },

  /**
   * Failed delivery → back to the store (ready_for_pickup, rider detached) so
   * it can be re-dispatched or cancelled. Only after the rider reported the
   * problem (no live rider task on the order).
   */
  returnToStore: async (orderId: string, reason?: string): Promise<Order> => {
    try {
      const response = await api.post<ApiResponse<Order>>(`/admin/orders/${orderId}/return-to-store`, {
        reason: reason || undefined,
      });
      return unwrap(response);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      throw new Error(error?.response?.data?.message || 'Failed to return the order to the store');
    }
  },

  assignToOcp: async (orderId: string, ocpId: string | null): Promise<{ id: string; ocpId: string | null }> => {
    const response = await api.patch<ApiResponse<{ id: string; ocpId: string | null }>>(
      `/admin/orders/${orderId}/assign-ocp`,
      { ocp_id: ocpId }
    );
    return unwrap(response);
  },

  setOcpPhoneVisibility: async (orderId: string, visible: boolean): Promise<{ id: string; phoneVisibleToOcp: boolean }> => {
    const response = await api.patch<ApiResponse<{ id: string; phoneVisibleToOcp: boolean }>>(
      `/admin/orders/${orderId}/ocp-phone`,
      { visible }
    );
    return unwrap(response);
  },

  getOrderTimeline: async (id: string): Promise<{
    status: OrderStatus;
    timestamp: string;
    note?: string;
  }[]> => {
    try {
      const response = await api.get<ApiResponse<{
        status: OrderStatus;
        timestamp: string;
        note?: string;
      }[]>>(`/admin/orders/${id}/timeline`);
      return unwrap(response);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      console.error('Error fetching order timeline:', error);
      throw new Error(error?.response?.data?.message || 'Failed to fetch order timeline');
    }
  },

  getOrderStats: async (period: 'today' | 'week' | 'month' | 'year' = 'today'): Promise<{
    totalOrders: number;
    totalSales: number;
    averageOrderValue: number;
    cancelledOrders: number;
  }> => {
    try {
      const response = await api.get<ApiResponse<{
        totalOrders: number;
        totalSales: number;
        averageOrderValue: number;
        cancelledOrders: number;
      }>>('/admin/orders/stats', { period });
      return unwrap(response);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      console.error('Error fetching order stats:', error);
      throw new Error(error?.response?.data?.message || 'Failed to fetch order stats');
    }
  },

  togglePhoneVisibility: async (id: string, show: boolean): Promise<Order> => {
    try {
      const response = await api.put<ApiResponse<Order>>(`/admin/orders/${id}/toggle-phone`, {
        showCustomerPhone: show,
      });
      return unwrap(response);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      console.error('Error toggling phone visibility:', error);
      throw new Error(error?.response?.data?.message || 'Failed to toggle phone visibility');
    }
  },

  /** The office itself took the cash: delivered + paid, held by this admin. */
  markPaymentReceived: async (id: string, why: Pick<StatusChangeInput, 'reasonCode' | 'reason'> = {}): Promise<Order> => {
    try {
      const response = await api.put<ApiResponse<Order>>(`/admin/orders/${id}/payment-received`, why);
      const order = unwrap(response);
      markOrdersSeen([id]);
      return order;
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      throw new Error(error?.response?.data?.message || 'Failed to mark payment received');
    }
  },

  /** Goods of an order cancelled on the road: back in the shop, or never came back. */
  closeGoodsDue: async (id: string, outcome: 'returned' | 'missing', note?: string): Promise<void> => {
    try {
      await api.post<ApiResponse<unknown>>(`/admin/orders/${id}/goods-due`, { outcome, note });
    } catch (errorCaught: unknown) {
      if (isQueued(errorCaught)) throw errorCaught;
      const error = asCaughtError(errorCaught);
      throw new Error(error?.response?.data?.message || 'Could not be saved');
    }
  },

  /** Record the actual packed weight (kg) of a variable-weight item; the
   *  server recomputes the line + order totals and returns the updated order. */
  updateItemWeight: async (orderId: string, itemId: string, weightKg: number): Promise<Order> => {
    try {
      const response = await api.put<ApiResponse<Order>>(
        `/admin/orders/${orderId}/items/${itemId}/weight`,
        { weightKg }
      );
      return unwrap(response);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      console.error('Error updating item weight:', error);
      throw new Error(error?.response?.data?.message || 'Failed to update weight');
    }
  },

  /** The same change on many orders; what could not change comes back with its reason. */
  bulkUpdateOrderStatus: async (orderIds: string[], change: StatusChangeInput): Promise<BulkStatusResult> => {
    try {
      const response = await api.put<ApiResponse<BulkStatusResult>>('/admin/orders/bulk-status', { orderIds, ...change });
      const result = unwrap(response);
      markOrdersSeen(orderIds);
      return { updated: result.updated, skipped: result.skipped ?? [], waiting: result.waiting ?? [] };
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      throw new Error(error?.response?.data?.message || 'Failed to update orders');
    }
  },

  deleteOrder: async (id: string): Promise<void> => {
    try {
      await api.delete<ApiResponse<void>>(`/admin/orders/${id}`);
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      console.error('Error deleting order:', error);
      throw new Error(error?.response?.data?.message || 'Failed to delete order');
    }
  },
};
