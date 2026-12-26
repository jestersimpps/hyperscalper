import { create } from 'zustand';
import { HyperliquidService } from '@/lib/services/hyperliquid.service';
import { useOrderStore } from './useOrderStore';
import { usePositionStore } from './usePositionStore';
import { useSettingsStore } from './useSettingsStore';
import { useSidebarPricesStore } from './useSidebarPricesStore';
import { isEntryOrder, isExitOrder, isTpFor, isSlFor } from '@/lib/utils/order-classification';
import { preview, cancelSelected } from '@/lib/services/order-lifecycle';
import { useGlobalPollingStore } from './useGlobalPollingStore';
import { mapHyperliquidOrder } from '@/lib/utils/order-mapper';
import { marketExecutionPrice, stopExecutionPrice } from '@/lib/trading-utils';
import type { OrderResponse } from '@nktkas/hyperliquid';
import type { Order } from '@/models/Order';
import toast from 'react-hot-toast';

const ORDER_COUNT = 5;
const TAKE_PROFIT_PERCENT = 2;
const MIN_NOTIONAL = 10; // Hyperliquid minimum order value in USD

// Resolve live mid from the WS-streamed sidebar store first (zero latency,
// no HTTP), fall back to a one-shot allMids fetch when WS hasn't seeded
// the coin yet OR when the stream has gone quiet (paused tab, dropped
// socket). Without the staleness check a frozen cache routes limit clicks
// to TRIGGER MARKET. Throws if no source has a price.
const MID_MAX_AGE_MS = 2000;
export const getLiveMid = async (service: HyperliquidService, symbol: string): Promise<number> => {
  const { prices, lastUpdate } = useSidebarPricesStore.getState();
  const cached = prices[symbol] ?? 0;
  const fresh = cached > 0 && Date.now() - lastUpdate < MID_MAX_AGE_MS;
  let mid = fresh ? cached : 0;
  if (!mid || mid <= 0) {
    const allMids = await service.getAllMids();
    mid = parseFloat(allMids[symbol] || '0');
  }
  if (!mid || mid <= 0) {
    throw new Error(`No live mid for ${symbol} — refusing to dispatch order`);
  }
  return mid;
};

function assertCurrent(service: HyperliquidService) {
  if (useTradingStore.getState().service !== service) throw new Error('Account changed');
}

function refreshAccount(service: HyperliquidService) {
  service.invalidateAccountCache();
  const poll = useGlobalPollingStore.getState();
  if (poll.service === service) void poll.fetchFastData(true);
}

type Preview = ReturnType<typeof preview>;
function reconcileSingleOrder(service: HyperliquidService, row: Preview, response: OrderResponse, success: string) {
  try {
    const result = row.settle(response?.response?.data?.statuses?.[0]);
    if (result === 'filled') refreshAccount(service);
    toast.success(result === 'filled' ? 'Order filled' : success);
  } catch (error) {
    toast.error(`Order rejected — ${message(error)}`);
  }
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

async function placeGroup(service: HyperliquidService, params: MarketOrderParams, buy: boolean, cloud: boolean) {
  const { symbol, currentPrice, priceInterval, percentage } = params;
  const sign = buy ? 1 : -1;
  const side = buy ? 'buy' : 'sell';
  const exitSide = buy ? 'sell' : 'buy';
  const stop = currentPrice - sign * 8 * priceInterval;
  const target = currentPrice * (1 + sign * TAKE_PROFIT_PERCENT / 100);
  const levels = cloud ? Array.from({ length: ORDER_COUNT }, (_, i) =>
    currentPrice - sign * 2 * priceInterval * (i + 1) / ORDER_COUNT) : [];
  const entries = levels.map(price => preview(symbol, side, 'limit', price));
  const sl = preview(symbol, exitSide, 'stop', stop);
  const tp = preview(symbol, exitSide, 'tp', target);
  const rows = [...entries, sl, tp];
  try {
    const [balance, meta] = await Promise.all([
      service.getAccountBalanceCached(), service.getMetadataCache(symbol),
    ]);
    const budget = Number(balance.accountValue) * percentage / 100;
    const format = (price: number) => service.formatPriceCached(price, meta);
    const stopPrice = format(stop);
    const targetPrice = format(target);
    if (!(Number(stopPrice) > 0 && Number(targetPrice) > 0 && currentPrice > 0 && priceInterval > 0)) {
      throw new Error('Invalid entry or exit price');
    }
    if (!Number.isFinite(budget) || budget < MIN_NOTIONAL * (cloud ? ORDER_COUNT : 1)) {
      throw new Error(cloud ? 'Cloud requires at least $50 for five entries' : 'Order below $10 minimum');
    }

    const leverage = useSettingsStore.getState().settings.orders.leverage;
    if (cloud) {
      const scale = 10 ** meta.sizeDecimals;
      const orders = levels.map((level, i) => {
        const p = format(level);
        const price = Number(p);
        const lots = Math.floor(budget * scale / (ORDER_COUNT * price));
        const size = Math.max(lots, Math.ceil(MIN_NOTIONAL * scale / price)) / scale;
        const s = service.formatSizeCached(size, meta);
        entries[i].update({ price, size: Number(s) });
        return { a: meta.coinIndex, b: buy, p, s, r: false, t: { limit: { tif: 'Gtc' as const } } };
      });
      const total = orders.reduce((sum, o) => sum + Number(o.p) * Number(o.s), 0);
      if (!Number.isFinite(total) || total > budget + 1e-8) {
        throw new Error('Cloud budget too small for five minimum orders after rounding');
      }
      const size = orders.reduce((sum, o) => sum + Number(o.s), 0);
      const exit = (p: string, tpsl: 'sl' | 'tp') => ({
        a: meta.coinIndex, b: !buy, r: true,
        p: tpsl === 'sl' ? format(stopExecutionPrice(Number(p), !buy)) : p,
        s: service.formatSizeCached(size, meta),
        t: { trigger: { triggerPx: p, isMarket: true, tpsl } },
      });
      sl.update({ price: Number(stopPrice), size });
      tp.update({ price: Number(targetPrice), size });
      assertCurrent(service);
      await service.setLeverage(symbol, leverage, meta);
      assertCurrent(service);
      const response = await service.placeBatchMixedOrders([...orders, exit(stopPrice, 'sl'), exit(targetPrice, 'tp')]);
      const errors: string[] = [];
      rows.forEach((row, index) => {
        try {
          row.settle(response?.response?.data?.statuses?.[index]);
        } catch (error) {
          const label = row === sl ? 'Stop loss' : row === tp ? 'Take profit' : `Entry ${index + 1}`;
          errors.push(`${label} — ${message(error)}`);
        }
      });
      refreshAccount(service);
      if (errors.length) throw new Error(`Check live cloud orders. ${errors.join('. ')}`);
      toast.success(buy ? 'Buy cloud placed' : 'Sell cloud placed');
      return;
    }

    const { size, wasBumped } = service.ensureMinNotional(budget / currentPrice, currentPrice, meta, MIN_NOTIONAL);
    const price = format(marketExecutionPrice(currentPrice, buy));
    assertCurrent(service);
    await service.setLeverage(symbol, leverage, meta);
    assertCurrent(service);
    const entry = buy
      ? await service.placeMarketBuy(symbol, size, price, meta)
      : await service.placeMarketSell(symbol, size, price, meta);
    const status = entry?.response?.data?.statuses?.[0];
    if (!status || !('filled' in status) || !(Number(status.filled.totalSz) > 0)) {
      refreshAccount(service);
      throw new Error(status && 'error' in status ? status.error : 'Market fill unconfirmed. Check positions.');
    }
    const filled = status.filled.totalSz;
    const paramsForExit = { coin: symbol, size: filled, isBuy: !buy };
    sl.update({ price: Number(stopPrice), size: Number(filled) });
    tp.update({ price: Number(targetPrice), size: Number(filled) });
    // The entry is live. Submit both protections on the original service,
    // including when the UI switched accounts while the entry was in flight.
    const results = await Promise.allSettled([
      service.placeStopLoss({ ...paramsForExit, triggerPrice: stopPrice }, meta)
        .then(r => sl.settle(r.response.data.statuses[0])),
      service.placeTakeProfit({ ...paramsForExit, triggerPrice: targetPrice }, meta)
        .then(r => tp.settle(r.response.data.statuses[0])),
    ]);
    refreshAccount(service);
    const failures = results.flatMap((r, i) => r.status === 'rejected'
      ? [`${i ? 'Take profit' : 'Stop loss'} unconfirmed — ${message(r.reason)}`] : []);
    const summary = `${symbol} ${buy ? 'long' : 'short'} filled ${filled} of ${size}`;
    if (failures.length) throw new Error(`${summary}. ${failures.join('. ')}`);
    toast.success(summary + (wasBumped ? ' (minimum size applied)' : ''));
  } finally {
    rows.forEach(row => row.rollback());
  }
}

interface MarketOrderParams {
  symbol: string;
  currentPrice: number;
  priceInterval: number;
  percentage: number;
}

interface ClosePositionParams {
  symbol: string;
  percentage: 25 | 50 | 75 | 100;
}

interface MoveStopLossParams {
  coin: string;
  percentage: 0 | 25 | 50 | 75;
}

interface LimitOrderAtPriceParams {
  symbol: string;
  price: number;
  isBuy: boolean;
  percentage: number;
  currentPrice: number;
}

interface ExitOrderAtPriceParams {
  symbol: string;
  price: number;
  percentage: 25 | 50 | 75 | 100;
  positionSide: 'long' | 'short';
  positionSize: number;
  currentPrice: number;
}

interface TradingStore {
  service: HyperliquidService | null;
  isExecuting: Record<string, boolean>;
  errors: Record<string, string | null>;

  setService: (service: HyperliquidService) => void;
  buyCloud: (params: MarketOrderParams) => Promise<void>;
  sellCloud: (params: MarketOrderParams) => Promise<void>;
  smLong: (params: MarketOrderParams) => Promise<void>;
  smShort: (params: MarketOrderParams) => Promise<void>;
  bigLong: (params: MarketOrderParams) => Promise<void>;
  bigShort: (params: MarketOrderParams) => Promise<void>;
  placeLimitOrderAtPrice: (params: LimitOrderAtPriceParams) => Promise<void>;
  placeExitOrderAtPrice: (params: ExitOrderAtPriceParams) => Promise<void>;
  closePosition: (params: ClosePositionParams) => Promise<void>;
  closePositions: (symbols: string[]) => Promise<string[]>;
  moveStopLoss: (params: MoveStopLossParams) => Promise<void>;
  cancelEntryOrders: (symbol: string) => Promise<void>;
  cancelExitOrders: (symbol: string) => Promise<void>;
  cancelTPOrders: (symbol: string) => Promise<void>;
  cancelSLOrders: (symbol: string) => Promise<void>;
  cancelAllOrders: (symbol: string) => Promise<void>;
  cancelOrder: (coin: string, oid: string) => Promise<void>;
}

async function execute(key: string, action: (service: HyperliquidService) => Promise<void>) {
  const { service } = useTradingStore.getState();
  if (!service) throw new Error('Service not initialized');
  const set = useTradingStore.setState;
  set(state => ({
    isExecuting: { ...state.isExecuting, [key]: true },
    errors: { ...state.errors, [key]: null },
  }));
  try {
    await action(service);
  } catch (error) {
    toast.error(message(error));
    if (useTradingStore.getState().service === service) {
      set(state => ({ errors: { ...state.errors, [key]: message(error) } }));
    }
    throw error;
  } finally {
    if (useTradingStore.getState().service === service) {
      set(state => ({ isExecuting: { ...state.isExecuting, [key]: false } }));
    }
  }
}

function cancel(symbol: string, key: string, select: (order: Order) => boolean, single = false) {
  return execute(`${key}_${symbol}`, async service => {
    const targets = useOrderStore.getState().getAllOrders(symbol).filter(select);
    if (!targets.length) {
      toast.error('No matching orders');
      return;
    }
    try {
      await cancelSelected(service, symbol, targets, single);
      toast.success(single ? 'Order cancelled' : `${targets.length} order(s) cancelled`);
    } catch (error) {
      refreshAccount(service);
      throw error;
    }
  });
}

export const useTradingStore = create<TradingStore>((set, get) => ({
  service: null,
  isExecuting: {},
  errors: {},

  setService: service => set({ service, isExecuting: {}, errors: {} }),

  buyCloud: p => execute(`buyCloud_${p.symbol}`, s => placeGroup(s, p, true, true)),
  sellCloud: p => execute(`sellCloud_${p.symbol}`, s => placeGroup(s, p, false, true)),
  smLong: p => execute(`smLong_${p.symbol}`, s => placeGroup(s, p, true, false)),
  smShort: p => execute(`smShort_${p.symbol}`, s => placeGroup(s, p, false, false)),
  bigLong: p => execute(`bigLong_${p.symbol}`, s => placeGroup(s, p, true, false)),
  bigShort: p => execute(`bigShort_${p.symbol}`, s => placeGroup(s, p, false, false)),

  placeLimitOrderAtPrice: params => execute(`limitOrder_${params.symbol}`, async service => {
    const { symbol, price, isBuy, percentage } = params;
    const cached = useSidebarPricesStore.getState().prices[symbol] ?? params.currentPrice;
    const type = (mid: number) => (isBuy ? price > mid : price < mid) ? 'trigger' : 'limit';
    const row = preview(symbol, isBuy ? 'buy' : 'sell', type(cached), price);
    try {
      const orderType = type(await getLiveMid(service, symbol));
      const [balance, meta] = await Promise.all([
        service.getAccountBalanceCached(), service.getMetadataCache(symbol),
      ]);
      const budget = Number(balance.accountValue) * percentage / 100;
      if (!(budget >= MIN_NOTIONAL && price > 0)) throw new Error('Invalid price or below $10 minimum');
      const { size } = service.ensureMinNotional(budget / price, price, meta, MIN_NOTIONAL);
      const formatted = service.formatPriceCached(price, meta);
      row.update({ orderType, price: Number(formatted), size: Number(size) });
      assertCurrent(service);
      await service.setLeverage(symbol, useSettingsStore.getState().settings.orders.leverage, meta);
      assertCurrent(service);
      const response = orderType === 'trigger'
        ? await service.placeTriggerMarketOrder({ coin: symbol, triggerPrice: formatted, size, isBuy }, meta)
        : await service.placeLimitOrder({ coin: symbol, isBuy, price: formatted, size, reduceOnly: false }, meta);
      service.invalidateAccountCache();
      reconcileSingleOrder(service, row, response, 'Order placed');
    } finally {
      row.rollback();
    }
  }),

  placeExitOrderAtPrice: params => execute(`exitOrder_${params.symbol}`, async service => {
    const { symbol, price, percentage, positionSide, positionSize, currentPrice } = params;
    const isBuy = positionSide === 'short';
    const takeProfit = isBuy ? price < currentPrice : price > currentPrice;
    const row = preview(symbol, isBuy ? 'buy' : 'sell', takeProfit ? 'tp' : 'stop', price);
    try {
      const meta = await service.getMetadataCache(symbol);
      const size = service.formatSizeCached(Math.abs(positionSize) * percentage / 100, meta);
      const triggerPrice = service.formatPriceCached(price, meta);
      row.update({ price: Number(triggerPrice), size: Number(size) });
      const exit = { coin: symbol, triggerPrice, size, isBuy };
      assertCurrent(service);
      const response = takeProfit
        ? await service.placeTakeProfit(exit, meta)
        : await service.placeStopLoss(exit, meta);
      reconcileSingleOrder(service, row, response, takeProfit ? 'Take profit placed' : 'Stop loss placed');
    } finally {
      row.rollback();
    }
  }),

  closePosition: ({ symbol, percentage }) => execute(`closePosition_${symbol}`, async service => {
    const [positions, currentPrice, metadata] = await Promise.all([
      service.getOpenPositions(),
      getLiveMid(service, symbol),
      service.getMetadataCache(symbol)
    ]);

    const position = positions.find(p => p.position.coin === symbol);

    if (!position) {
      throw new Error(`No open position for ${symbol}`);
    }

    const fullSize = Math.abs(parseFloat(position.position.szi));
    const sizeToClose = percentage === 100 ? undefined : ((fullSize * percentage) / 100).toString();

    const isLong = parseFloat(position.position.szi) > 0;
    const closePrice = service.formatPriceCached(marketExecutionPrice(currentPrice, !isLong), metadata);

    assertCurrent(service);
    const response = await service.closePosition({
      coin: symbol,
      size: sizeToClose,
    }, closePrice, metadata, position);

    refreshAccount(service);
    const status = response?.response?.data?.statuses?.[0];
    if (!status || !('filled' in status)) throw new Error('Close unconfirmed. Check position.');
    toast.success(Number(status.filled.totalSz) >= fullSize ? 'Position closed' : `Closed ${status.filled.totalSz} ${symbol}`);
  }),

  closePositions: async symbols => {
    const { service } = get();
    const failed: string[] = [];
    for (const symbol of symbols) {
      if (get().service !== service) {
        failed.push(symbol);
        continue;
      }
      await get().closePosition({ symbol, percentage: 100 }).catch(() => failed.push(symbol));
    }
    return failed;
  },

  moveStopLoss: ({ coin, percentage }) => execute(`moveStopLoss_${coin}`, async service => {
    const [positions, mid, meta, orders] = await Promise.all([
      service.getOpenPositions(), getLiveMid(service, coin), service.getMetadataCache(coin), service.getOpenOrders(),
    ]);
    const position = positions.find(p => p.position.coin === coin)?.position;
    if (!position) throw new Error(`No open position for ${coin}`);
    const isBuy = Number(position.szi) < 0;
    const entry = Number(position.entryPx);
    const triggerPrice = service.formatPriceCached(entry + (mid - entry) * percentage / 100, meta);
    if (!(Number(triggerPrice) > 0) || (isBuy ? Number(triggerPrice) <= mid : Number(triggerPrice) >= mid)) {
      throw new Error('Stop would trigger immediately');
    }
    const stops = orders.filter(o => {
      if (o.coin !== coin || !o.isTrigger) return false;
      const mapped = mapHyperliquidOrder(o);
      return mapped.orderType === 'stop' && mapped.side === (isBuy ? 'buy' : 'sell');
    });
    if (stops.length > 1) throw new Error('Multiple stops found. No stop was moved.');
    const existing = stops[0];
    const amount = Number(existing?.sz) || Math.abs(Number(position.szi));
    const size = service.formatSizeCached(amount, meta);
    assertCurrent(service);
    const row = preview(coin, isBuy ? 'buy' : 'sell', 'stop', Number(triggerPrice));
    row.update({ size: amount });
    try {
      const exit = { coin, isBuy, size, triggerPrice };
      const result = existing
        ? await service.modifyStopLoss(existing.oid, exit, meta)
        : await service.placeStopLoss(exit, meta);
      const status = result?.response?.data?.statuses?.[0];
      const outcome = row.settle(status);
      if (existing && get().service === service && status && 'resting' in status &&
          status.resting.oid !== existing.oid) {
        useOrderStore.getState().confirmCancellation(coin, String(existing.oid));
      }
      toast.success(outcome === 'filled' ? 'Stop filled' : 'Stop loss moved');
    } finally {
      row.rollback();
      refreshAccount(service);
    }
  }),

  cancelEntryOrders: coin => cancel(coin, 'cancelEntry', isEntryOrder),
  cancelExitOrders: coin => cancel(coin, 'cancelExit', isExitOrder),
  cancelTPOrders: coin => {
    const pos = usePositionStore.getState().positions[coin];
    return cancel(coin, 'cancelTP', order => !!pos && isTpFor(order, pos));
  },
  cancelSLOrders: coin => {
    const pos = usePositionStore.getState().positions[coin];
    return cancel(coin, 'cancelSL', order => !!pos && isSlFor(order, pos));
  },
  cancelAllOrders: coin => cancel(coin, 'cancelAll', () => true),
  cancelOrder: (coin, oid) => cancel(coin, 'cancel', order => order.oid === oid, true),
}));
