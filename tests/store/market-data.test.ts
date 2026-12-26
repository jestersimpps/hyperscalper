import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useCandleStore as candles } from '@/stores/useCandleStore';
import { useGlobalPollingStore as polling } from '@/stores/useGlobalPollingStore';
import { useMarketRegimeStore as regime } from '@/stores/useMarketRegimeStore';
import { useTopSymbolsStore as top } from '@/stores/useTopSymbolsStore';
import { usePositionStore as positions } from '@/stores/usePositionStore';
import { useOrderStore as orders } from '@/stores/useOrderStore';
import { useSettingsStore as settings } from '@/stores/useSettingsStore';
import { calculateEMA, calculateEMAMemoized, calculateStochastic, calculateStochasticMemoized } from '@/lib/indicators';
import { getWebSocketService, resetWebSocketNetwork } from '@/lib/websocket/websocket-singleton';

const sdk = vi.hoisted(() => ({
  candle: vi.fn(), close: vi.fn(async () => {}), urls: [] as string[], sockets: [] as EventTarget[],
}));
vi.mock('@nktkas/hyperliquid', () => ({
  WebSocketTransport: class {
    socket = new EventTarget();
    close = sdk.close;
    constructor({ url }: { url: string }) { sdk.urls.push(url); sdk.sockets.push(this.socket); }
  },
  EventClient: class { candle = sdk.candle; },
}));

const meta = {
  meta: { universe: Array.from({ length: 5 }, (_, i) => ({ name: 'X' + i })) },
  assetCtxs: [98, 99, 100, 101, 102].map(mark => ({ markPx: String(mark), prevDayPx: '100', dayNtlVlm: '1' })),
};
const bar = (time: number, close = 100) => ({ open: 100, high: 101, low: 99, close, volume: 1, time });

beforeEach(() => {
  vi.clearAllMocks();
  for (const store of [candles, polling, regime, top, positions, orders, settings]) {
    store.setState(store.getInitialState() as any);
  }
});

afterEach(() => {
  vi.useRealTimers();
  resetWebSocketNetwork(false);
});

it('preserves last known snapshots on failure and clears them on confirmed empty responses', async () => {
  const service = {
    getOpenOrders: vi.fn().mockRejectedValueOnce(Error()).mockResolvedValue([]),
    getOpenPositions: vi.fn().mockRejectedValueOnce(Error()).mockResolvedValue([]),
    seedLeverageFromPositions: vi.fn(),
  };
  orders.setState({ orders: { BTC: [{ oid: '7' } as any] } });
  positions.setState({ positions: { BTC: { size: 1 } as any } });
  polling.setState({ service: service as any });
  await polling.getState().fetchFastData();
  expect(polling.getState()).toMatchObject({ staleOrders: true, stalePositions: true, lastFastPollTime: null });
  expect(orders.getState().orders.BTC[0].oid).toBe('7');
  expect(positions.getState().positions.BTC?.size).toBe(1);
  await polling.getState().fetchFastData();
  expect(polling.getState()).toMatchObject({ staleOrders: false, stalePositions: false });
  expect(orders.getState().orders).toEqual({});
  expect(positions.getState().positions).toEqual({});
});

it('ignores late account responses after switching services', async () => {
  const request = Promise.withResolvers<unknown[]>();
  polling.setState({ service: { getOpenPositions: () => request.promise, getOpenOrders: async () => [] } as any });
  const read = polling.getState().fetchFastData();
  polling.setState({ service: {} as any });
  request.resolve([{ position: { coin: 'BTC', szi: '1' } }]);
  await read;
  expect(positions.getState().positions).toEqual({});
});

it('starts a sweep on the first successful metadata response', async () => {
  const fetchCandleData = vi.fn();
  polling.setState({ service: { getMetaAndAssetCtxs: async () => meta } as any, fetchCandleData });
  await polling.getState().fetchSlowData();
  expect(top.getState().symbols).toHaveLength(5);
  expect(fetchCandleData).toHaveBeenCalledOnce();
});

it('waits for the ten-minute refresh and merges by time without dropping history', async () => {
  const request = Promise.withResolvers<unknown[]>();
  const getCandles = vi.fn(() => request.promise);
  const now = Date.now();
  const cache = Array.from({ length: 1200 }, (_, i) => bar(now - (1200 - i) * 60000));
  top.setState({ symbols: [{ name: 'BTC', volume: 1 }] });
  polling.setState({ service: {} as any, isFirstCandleFetch: false });
  candles.setState({ service: { getCandles } as any, candles: { 'BTC-1m': cache as any } });
  const sweep = polling.getState().fetchCandleData();
  const { startTime, endTime } = (getCandles.mock.calls[0] as any)[0];
  expect(endTime - startTime).toBe(600000);
  expect(polling.getState().lastCandlePollTime).toBeNull();
  request.resolve([bar(now - 60000, 102), bar(now)]);
  await sweep;
  expect(polling.getState().lastCandlePollTime).toBeTruthy();
  const series = candles.getState().candles['BTC-1m'];
  expect(series).toHaveLength(1201);
  expect(series.at(-2)?.close).toBe(102);
});

it('prefetches higher intervals only for enabled scanners and configured markets', async () => {
  vi.useFakeTimers();
  const getCandles = vi.fn(async () => []);
  const initial = settings.getState().settings;
  settings.setState({ settings: { ...initial, scanner: {
    ...initial.scanner, enabled: true, topMarkets: 1,
    stochasticScanner: { ...initial.scanner.stochasticScanner, enabled: true, timeframes: ['15m'] },
    channelScanner: { ...initial.scanner.channelScanner, enabled: false, timeframes: ['1h'] },
  } } });
  top.setState({ symbols: [{ name: 'BTC', volume: 10 }, { name: 'ETH', volume: 9 }] });
  polling.setState({ service: {} as any });
  candles.setState({ service: { getCandles } as any });
  const sweep = polling.getState().fetchCandleData();
  await vi.runAllTimersAsync();
  await sweep;
  expect(getCandles.mock.calls.map((args: any) => args[0].coin + args[0].interval)).toEqual(['BTC1m', 'ETH1m', 'BTC15m']);
});

it('shares subscriptions and cancels startup on immediate unmount', async () => {
  const unsubscribe = vi.fn();
  sdk.candle.mockResolvedValue({ unsubscribe });
  const store = candles.getState();
  store.subscribeToCandles('ETH', '1m');
  store.unsubscribeFromCandles('ETH', '1m');
  store.subscribeToCandles('BTC', '1m');
  store.subscribeToCandles('BTC', '1m');
  await Promise.resolve();
  expect(sdk.candle).toHaveBeenCalledOnce();
  expect(candles.getState().subscriptions['BTC-1m'].refCount).toBe(2);
  store.unsubscribeFromCandles('BTC', '1m');
  expect(unsubscribe).not.toHaveBeenCalled();
  store.unsubscribeFromCandles('BTC', '1m');
  await Promise.resolve();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('restores only the streams that are still wanted after a reconnect', async () => {
  sdk.candle.mockResolvedValue({ unsubscribe: vi.fn() });
  const { service } = getWebSocketService();
  const onCandle = vi.fn();
  service.subscribeToCandles({ coin: 'BTC', interval: '1m' }, onCandle);
  const dropped = service.subscribeToCandles({ coin: 'ETH', interval: '1m' }, vi.fn());
  await Promise.resolve();
  const socket = sdk.sockets.at(-1)!;
  socket.dispatchEvent(new Event('open'));
  expect(sdk.candle).toHaveBeenCalledTimes(2);

  socket.dispatchEvent(new Event('close'));
  service.unsubscribe(dropped);
  socket.dispatchEvent(new Event('open'));
  expect(sdk.candle).toHaveBeenCalledTimes(3);
  expect(sdk.candle.mock.lastCall![0]).toEqual({ coin: 'BTC', interval: '1m' });
  sdk.candle.mock.lastCall![1]({ t: 1, o: '1', h: '1', l: '1', c: '1', v: '1' });
  expect(onCandle).toHaveBeenCalledOnce();
});

it('recreates streams on the selected network', async () => {
  for (const testnet of [true, false]) {
    resetWebSocketNetwork(testnet);
    getWebSocketService().service.subscribeToCandles({ coin: 'BTC', interval: '1m' }, vi.fn());
    await Promise.resolve();
    expect(sdk.urls.at(-1)?.includes('testnet')).toBe(testnet);
  }
  expect(sdk.close).toHaveBeenCalledOnce();
});

it('does not manufacture volatility from identical snapshots', () => {
  for (let i = 0; i < 60; i++) {
    regime.getState().updateFromGlobalPoll(meta as any);
    expect(regime.getState().features?.volZ).toBe(0);
    expect(regime.getState().current).toBe('ACCUMULATION');
  }
});

it('recalculates indicators after corrections to highs and interior closes', () => {
  const bars = Array.from({ length: 50 }, (_, i) => bar(i)) as any[];
  const updated = [...bars.slice(0, -1), { ...bars.at(-1), high: 105 }];
  calculateStochasticMemoized(bars, 14, 3, 3);
  expect(calculateStochasticMemoized(updated, 14, 3, 3)).toEqual(calculateStochastic(updated, 14, 3, 3));
  const values = bars.map(b => b.close);
  calculateEMAMemoized(values, 3);
  const corrected = values.map((v, i) => i === 47 ? 150 : v);
  expect(calculateEMAMemoized(corrected, 3)).toEqual(calculateEMA(corrected, 3));
});
