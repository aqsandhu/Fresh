import { useEffect, useRef } from 'react';

/**
 * "Open order" on the new-order bar works from every page: the bar asks here,
 * the Orders page (already open, or opening because of the click) shows it.
 */
let requested: string | null = null;
const listeners = new Set<() => void>();

export function requestOpenOrder(orderId: string): void {
  requested = orderId;
  listeners.forEach((fn) => fn());
}

export function useOpenOrderRequest(open: (orderId: string) => void): void {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const take = () => {
      if (!requested) return;
      const id = requested;
      requested = null;
      openRef.current(id);
    };
    take();
    listeners.add(take);
    return () => {
      listeners.delete(take);
    };
  }, []);
}
