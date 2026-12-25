import { api } from './api';
import type { ApiResponse } from '@/types';

export interface BadgeCounts {
  orders: number;
  consumerOrders: number;
  restaurantOrders: number;
  riderApplications: number;
  restaurantRequests: number;
  /** Entries waiting for this admin's approval (J1). */
  approvals?: number;
  /** Riders' cash hand-ins waiting to be counted (only for who may receive). */
  riderCashHandIns?: number;
  /** Cancelled on the road, goods still with the rider. */
  goodsDue?: number;
}

export const badgeService = {
  counts: async (): Promise<BadgeCounts> => {
    const res = await api.get<ApiResponse<BadgeCounts>>('/admin/badge-counts');
    return res.data || {
      orders: 0,
      consumerOrders: 0,
      restaurantOrders: 0,
      riderApplications: 0,
      restaurantRequests: 0,
    };
  },
};
