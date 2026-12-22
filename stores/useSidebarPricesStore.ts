import { create } from 'zustand';
import { getWebSocketService } from '@/lib/websocket/websocket-singleton';
import type { ExchangeWebSocketService } from '@/lib/websocket/exchange-websocket.interface';
import { useWebSocketStatusStore } from '@/stores/useWebSocketStatusStore';

interface SidebarPricesStore {
  prices: Record<string, number>;
  lastUpdate: number;
  isSubscribed: boolean;
  refCount: number;
  subscriptionId: string | null;
  wsService: ExchangeWebSocketService | null;
  cleanup: (() => void) | null;

  subscribe: () => void;
  unsubscribe: () => void;
  getPrice: (coin: string) => number | null;
}

export const useSidebarPricesStore = create<SidebarPricesStore>((set, get) => ({
  prices: {},
  lastUpdate: 0,
  isSubscribed: false,
  refCount: 0,
  subscriptionId: null,
  wsService: null,
  cleanup: null,

  subscribe: () => {
    const { isSubscribed } = get();

    if (isSubscribed) {
      set({ refCount: get().refCount + 1 });
      return;
    }

    const { service, trackSubscription } = getWebSocketService('hyperliquid');
    const cleanup = trackSubscription();

    const subscriptionId = service.subscribeToAllMids((mids) => {
      set({ prices: mids, lastUpdate: Date.now() });
    });

    useWebSocketStatusStore.getState().setStreamSubscriptionCount('prices', 1);
    set({ isSubscribed: true, refCount: 1, subscriptionId, wsService: service, cleanup });
  },

  unsubscribe: () => {
    const { subscriptionId, wsService, isSubscribed, cleanup } = get();

    if (!isSubscribed || !subscriptionId) {
      return;
    }

    if (get().refCount > 1) {
      set({ refCount: get().refCount - 1 });
      return;
    }
    if (wsService) wsService.unsubscribe(subscriptionId);
    if (cleanup) cleanup();
    useWebSocketStatusStore.getState().setStreamSubscriptionCount('prices', 0);
    set({ isSubscribed: false, refCount: 0, lastUpdate: 0, subscriptionId: null, wsService: null, cleanup: null, prices: {} });
  },

  getPrice: (coin: string) => {
    return get().prices[coin] || null;
  },
}));
