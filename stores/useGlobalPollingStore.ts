import { create } from 'zustand';
import { HyperliquidService } from '@/lib/services/hyperliquid.service';
import { useOrderStore } from './useOrderStore';
import { usePositionStore } from './usePositionStore';
import { useSymbolVolatilityStore } from './useSymbolVolatilityStore';
import { useTopSymbolsStore } from './useTopSymbolsStore';
import { useMarketRegimeStore } from './useMarketRegimeStore';
import { useCandleStore } from './useCandleStore';
import { useScannerStore } from './useScannerStore';
import { useSettingsStore } from './useSettingsStore';
import { DEFAULT_CANDLE_COUNT } from '@/lib/constants';
import { INTERVAL_TO_MS } from '@/lib/time-utils';
import type { TimeInterval } from '@/types';
import type { PerpsMeta } from '@nktkas/hyperliquid';
import type { AssetCtx } from '@/lib/services/types';

interface GlobalPollingStore {
  service: HyperliquidService | null;
  fastPollingInterval: NodeJS.Timeout | null;
  slowPollingInterval: NodeJS.Timeout | null;
  candlePollingInterval: NodeJS.Timeout | null;
  isPolling: boolean;
  lastFastPollTime: number | null;
  lastSlowPollTime: number | null;
  lastCandlePollTime: number | null;
  isFirstCandleFetch: boolean;
  fastFetchInFlight: boolean;
  refreshQueued: boolean;
  staleOrders: boolean;
  stalePositions: boolean;
  slowFetchInFlight: boolean;
  candleFetchInFlight: boolean;
  lastMetaSnapshot: { meta: PerpsMeta; assetCtxs: AssetCtx[] } | null;
  lastHigherTfFetch: Record<string, number>;

  setService: (service: HyperliquidService) => void;
  startGlobalPolling: () => void;
  stopGlobalPolling: () => void;
  pauseBackgroundPolling: () => void;
  resumeBackgroundPolling: () => void;
  fetchFastData: (force?: boolean) => Promise<void>;
  fetchSlowData: () => Promise<void>;
  fetchCandleData: () => Promise<void>;
  triggerSlowPoll: () => Promise<void>;
}

export const useGlobalPollingStore = create<GlobalPollingStore>((set, get) => ({
  service: null,
  fastPollingInterval: null,
  slowPollingInterval: null,
  candlePollingInterval: null,
  isPolling: false,
  lastFastPollTime: null,
  lastSlowPollTime: null,
  lastCandlePollTime: null,
  isFirstCandleFetch: true,
  fastFetchInFlight: false,
  refreshQueued: false,
  staleOrders: false,
  stalePositions: false,
  slowFetchInFlight: false,
  candleFetchInFlight: false,
  lastMetaSnapshot: null,
  lastHigherTfFetch: {},

  setService: (service: HyperliquidService) => {
    if (get().service !== service) {
      get().stopGlobalPolling();
      set({ ...useGlobalPollingStore.getInitialState(), service });
    }
    get().startGlobalPolling();
  },

  fetchFastData: async (force = false) => {
    const { service, fastFetchInFlight } = get();
    if (!service) return;
    if (fastFetchInFlight) {
      if (force) set({ refreshQueued: true });
      return;
    }
    set({ fastFetchInFlight: true, refreshQueued: false });
    try {
      const [orders, positions] = await Promise.allSettled([
        service.getOpenOrders(), service.getOpenPositions(),
      ]);
      if (get().service !== service || get().refreshQueued) return;
      if (orders.status === 'fulfilled') {
        useOrderStore.getState().updateOrdersFromGlobalPoll(orders.value);
      }
      if (positions.status === 'fulfilled') {
        usePositionStore.getState().updatePositionsFromGlobalPoll(positions.value);
        service.seedLeverageFromPositions(positions.value);
      }
      set({
        staleOrders: orders.status === 'rejected',
        stalePositions: positions.status === 'rejected',
        lastFastPollTime: orders.status === 'fulfilled' && positions.status === 'fulfilled'
          ? Date.now() : get().lastFastPollTime,
      });
    } finally {
      if (get().service === service) {
        set({ fastFetchInFlight: false });
        if (get().refreshQueued) await get().fetchFastData();
      }
    }
  },

  fetchSlowData: async () => {
    const { service, slowFetchInFlight } = get();
    if (!service || slowFetchInFlight) {
      return;
    }

    set({ slowFetchInFlight: true });
    try {
      const topSymbolsStore = useTopSymbolsStore.getState();
      const symbolsBeforeUpdate = topSymbolsStore.symbols.length;

      const metaData = await service.getMetaAndAssetCtxs().catch(() => null);

      if (get().service !== service || !metaData) return;
      useSymbolVolatilityStore.getState().updateFromGlobalPoll(metaData);
      topSymbolsStore.updateFromGlobalPoll(metaData);
      useMarketRegimeStore.getState().updateFromGlobalPoll(metaData);
      if (symbolsBeforeUpdate === 0 && useTopSymbolsStore.getState().symbols.length > 0) {
        void get().fetchCandleData();
      }
      set({ lastSlowPollTime: Date.now(), lastMetaSnapshot: metaData });
    } catch {
      // swallow - next tick will retry
    } finally {
      if (get().service === service) set({ slowFetchInFlight: false });
    }
  },

  fetchCandleData: async () => {
    const { service, isFirstCandleFetch, candleFetchInFlight } = get();
    if (!service || candleFetchInFlight) {
      return;
    }

    set({ candleFetchInFlight: true });
    try {
      const symbols = useTopSymbolsStore.getState().symbols.slice(0, 20);
      if (!symbols.length) return;

      const scanner = useSettingsStore.getState().settings.scanner;
      const intervals = new Set<TimeInterval>();
      if (scanner.enabled) {
        for (const config of Object.values(scanner)) {
          if (config?.enabled && Array.isArray(config.timeframes)) {
            for (const tf of config.timeframes) {
              if (tf === '15m' || tf === '1h') intervals.add(tf);
            }
          }
        }
      }

      const last = { ...get().lastHigherTfFetch };
      const jobs: { coin: string; tf: TimeInterval }[] = symbols.map(s => ({ coin: s.name, tf: '1m' }));
      for (const tf of intervals) {
        const period = tf === '15m' ? 300_000 : 1_800_000;
        for (const { name: coin } of symbols.slice(0, scanner.topMarkets)) {
          if (Date.now() - (last[coin + '-' + tf] ?? 0) >= period) jobs.push({ coin, tf });
        }
      }

      // Stagger launches and cap outstanding requests on slow connections.
      const running = new Set<Promise<void>>();
      const run = async (coin: string, tf: TimeInterval) => {
        const store = useCandleStore.getState();
        const key = coin + '-' + tf;
        if (store.activeSymbol === coin || store.loading[key]) return;
        const cached = store.candles[key];
        const end = Date.now();
        const ms = INTERVAL_TO_MS[tf];
        const full = end - DEFAULT_CANDLE_COUNT * ms;
        const start = !isFirstCandleFetch && cached?.length >= 10
          ? Math.max(full, Math.min(cached[cached.length - 1].time, end - 10 * ms))
          : full;
        await store.fetchCandles(coin, tf, start, end);
        if (tf !== '1m' && !useCandleStore.getState().errors[key]) last[key] = end;
      };
      for (const [index, { coin, tf }] of jobs.entries()) {
        if (index) await new Promise(resolve => setTimeout(resolve, 200));
        if (running.size >= 4) await Promise.race(running);
        if (get().service !== service) return;
        const job = run(coin, tf).catch(() => {}).finally(() => running.delete(job));
        running.add(job);
      }
      await Promise.all(running);
      if (get().service !== service) return;
      set({ lastCandlePollTime: Date.now(), isFirstCandleFetch: false, lastHigherTfFetch: last });
    } finally {
      if (get().service === service) set({ candleFetchInFlight: false });
    }
  },

  triggerSlowPoll: async () => {
    await get().fetchSlowData();
  },

  startGlobalPolling: () => {
    const { fastPollingInterval, slowPollingInterval, candlePollingInterval, fetchFastData, fetchSlowData, fetchCandleData } = get();

    if (fastPollingInterval || slowPollingInterval || candlePollingInterval) {
      return;
    }

    fetchFastData();
    fetchSlowData();
    fetchCandleData();

    const fastIntervalId = setInterval(() => {
      fetchFastData();
    }, 5000);

    const slowIntervalId = setInterval(() => {
      fetchSlowData();
    }, 60000);

    const candleIntervalId = setInterval(() => {
      fetchCandleData();
    }, 60000);

    set({
      fastPollingInterval: fastIntervalId,
      slowPollingInterval: slowIntervalId,
      candlePollingInterval: candleIntervalId,
      isPolling: true
    });
  },

  stopGlobalPolling: () => {
    const { fastPollingInterval, slowPollingInterval, candlePollingInterval } = get();

    if (fastPollingInterval) {
      clearInterval(fastPollingInterval);
    }

    if (slowPollingInterval) {
      clearInterval(slowPollingInterval);
    }

    if (candlePollingInterval) {
      clearInterval(candlePollingInterval);
    }

    set({
      fastPollingInterval: null,
      slowPollingInterval: null,
      candlePollingInterval: null,
      isPolling: false
    });
  },

  pauseBackgroundPolling: () => {
    const { slowPollingInterval, candlePollingInterval } = get();
    const scannerRunning = useScannerStore.getState().status.isRunning;

    if (slowPollingInterval) {
      clearInterval(slowPollingInterval);
    }

    const updates: Partial<GlobalPollingStore> = {
      slowPollingInterval: null,
    };

    if (!scannerRunning && candlePollingInterval) {
      clearInterval(candlePollingInterval);
      updates.candlePollingInterval = null;
    }

    set(updates);
  },

  resumeBackgroundPolling: () => {
    const { service, slowPollingInterval, candlePollingInterval, fetchSlowData, fetchCandleData } = get();

    if (!service) {
      return;
    }

    const updates: Partial<GlobalPollingStore> = {};

    if (!slowPollingInterval) {
      fetchSlowData();
      updates.slowPollingInterval = setInterval(() => {
        fetchSlowData();
      }, 60000);
    }

    if (!candlePollingInterval) {
      fetchCandleData();
      updates.candlePollingInterval = setInterval(() => {
        fetchCandleData();
      }, 60000);
    }

    if (Object.keys(updates).length > 0) {
      set(updates);
    }
  },
}));

if (typeof window !== 'undefined') {
  const cleanup = () => {
    const { stopGlobalPolling } = useGlobalPollingStore.getState();
    stopGlobalPolling();
  };

  window.addEventListener('beforeunload', cleanup);

  document.addEventListener('visibilitychange', () => {
    const { isPolling, pauseBackgroundPolling, resumeBackgroundPolling } = useGlobalPollingStore.getState();
    if (!isPolling) {
      return;
    }
    if (document.hidden) {
      pauseBackgroundPolling();
    } else {
      resumeBackgroundPolling();
    }
  });
}
