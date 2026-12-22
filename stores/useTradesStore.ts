import { create } from 'zustand';
import { getWebSocketService } from '@/lib/websocket/websocket-singleton';
import type { Trade } from '@/types';
import type { ExchangeWebSocketService } from '@/lib/websocket/exchange-websocket.interface';
import { useWebSocketStatusStore } from '@/stores/useWebSocketStatusStore';
import { formatTrade } from '@/lib/format-utils';

interface TradesStore {
  trades: Record<string, Trade[]>;
  loading: Record<string, boolean>;
  errors: Record<string, string | null>;
  subscriptions: Record<string, { subscriptionId: string; cleanup: () => void; refCount: number }>;
  wsService: ExchangeWebSocketService | null;

  subscribeToTrades: (coin: string) => void;
  unsubscribeFromTrades: (coin: string) => void;
  cleanup: () => void;
}

const MAX_TRADES = 300;

export const useTradesStore = create<TradesStore>((set, get) => ({
  trades: {},
  loading: {},
  errors: {},
  subscriptions: {},
  wsService: null,

  subscribeToTrades: (coin) => {
    const { subscriptions } = get();

    if (subscriptions[coin]) {
      const current = subscriptions[coin];
      set({ subscriptions: { ...subscriptions, [coin]: { ...current, refCount: current.refCount + 1 } } });
      return;
    }

    const { service, trackSubscription } = getWebSocketService('hyperliquid');

    const cleanup = trackSubscription();

    const subscriptionId = service.subscribeToTrades(
      { coin },
      (tradeBatch) => {
        set((state) => {
          const existingTrades = state.trades[coin] || [];
          const trades = Array.isArray(tradeBatch) ? tradeBatch : [tradeBatch];

          const existingTradeKeys = new Set(
            existingTrades.map(t => `${t.time}-${t.price}-${t.size}`)
          );

          const newTrades = trades
            .filter(trade => !existingTradeKeys.has(`${trade.time}-${trade.price}-${trade.size}`))
            .map(trade => formatTrade(trade, coin));

          const updatedTrades = [...newTrades, ...existingTrades].slice(0, MAX_TRADES);

          return {
            trades: { ...state.trades, [coin]: updatedTrades },
          };
        });
      }
    );

    set((state) => {
      const newSubscriptions = {
        ...state.subscriptions,
        [coin]: { subscriptionId, cleanup, refCount: 1 }
      };
      const subscriptionCount = Object.keys(newSubscriptions).length;
      useWebSocketStatusStore.getState().setStreamSubscriptionCount('trades', subscriptionCount);

      return {
        wsService: service,
        subscriptions: newSubscriptions,
      };
    });
  },

  unsubscribeFromTrades: (coin) => {
    const { subscriptions, wsService } = get();

    const subscription = subscriptions[coin];
    if (!subscription) {
      return;
    }

    if (subscription.refCount > 1) {
      set({ subscriptions: { ...subscriptions, [coin]: { ...subscription, refCount: subscription.refCount - 1 } } });
      return;
    }
    if (wsService) {
      wsService.unsubscribe(subscription.subscriptionId);
    }
    subscription.cleanup();

    const newSubscriptions = { ...subscriptions };
    delete newSubscriptions[coin];
    const subscriptionCount = Object.keys(newSubscriptions).length;
    useWebSocketStatusStore.getState().setStreamSubscriptionCount('trades', subscriptionCount);

    set({ subscriptions: newSubscriptions });
  },

  cleanup: () => {
    const { subscriptions, wsService } = get();

    Object.entries(subscriptions).forEach(([, subscription]) => {
      if (wsService) {
        wsService.unsubscribe(subscription.subscriptionId);
      }
      subscription.cleanup();
    });

    set({
      subscriptions: {},
      wsService: null,
    });
  },
}));
