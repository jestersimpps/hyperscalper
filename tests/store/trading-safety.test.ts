import { beforeEach, describe, expect, it, vi } from 'vitest';
import toast from 'react-hot-toast';
import { useTradingStore as trades } from '@/stores/useTradingStore';
import { useOrderStore as orders } from '@/stores/useOrderStore';
import { useSidebarPricesStore as prices } from '@/stores/useSidebarPricesStore';
import { HyperliquidService } from '@/lib/services/hyperliquid.service';
import { accountCache } from '@/lib/services/account-cache.service';
import { placeOrder } from '@/lib/desktop/bridge-actions';
import { mapHyperliquidOrder } from '@/lib/utils/order-mapper';
import { isSlFor, isTpFor, isEntryOrder } from '@/lib/utils/order-classification';
import { createFakeService, DEFAULT_ORDER_RESPONSE as resting } from '../helpers/fake-service';

const symbol = 'BTC';
const params = { symbol, currentPrice: 100, percentage: 10, priceInterval: 1 };
const limit = { ...params, isBuy: true, price: 99 };
const filled = { status: 'ok', response: { type: 'order', data: {
  statuses: [{ filled: { oid: 51, totalSz: '0.25', avgPx: '99' } }],
} } };
const success = { status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } };
const stop = {
  coin: symbol, side: 'A', sz: '1', isTrigger: true, triggerPx: '95',
  orderType: 'Stop Market', reduceOnly: true, isPositionTpsl: true, oid: 7,
};
const target = { ...stop, orderType: 'Take Profit Market', triggerPx: '110', oid: 8 };

function install(extra: Record<string, unknown> = {}) {
  const service = { ...createFakeService(), ...extra };
  trades.getState().setService(service as any);
  orders.getState().setService(service as any);
  return service;
}

function wireService() {
  const service = new HyperliquidService(null, 'test', true);
  const wallet = { order: vi.fn().mockResolvedValue(resting), updateLeverage: vi.fn().mockResolvedValue({ status: 'ok' }) };
  (service as any).walletClient = wallet;
  vi.spyOn(service, 'getMetadataCache').mockResolvedValue({ coinIndex: 0, sizeDecimals: 3, maxLeverage: 50, timestamp: 0 });
  vi.spyOn(service, 'getAccountBalanceCached').mockResolvedValue({ accountValue: '1000', withdrawable: '1000', marginUsed: '0' });
  trades.getState().setService(service);
  prices.setState({ prices: { BTC: 100 }, lastUpdate: Date.now() });
  return { wallet, service };
}

beforeEach(() => {
  vi.clearAllMocks();
  trades.setState(trades.getInitialState());
  orders.setState(orders.getInitialState());
  prices.setState(prices.getInitialState());
});

describe('order acknowledgement and cancellation', () => {
  it.each(['single', 'all'])('waits for the exchange ID on %s cancellation', async mode => {
    const ack = Promise.withResolvers<typeof resting>();
    const cancelOrder = vi.fn().mockResolvedValue(success);
    const cancelOrdersByOid = vi.fn().mockResolvedValue({ response: success, attemptedOids: ['999'] });
    const service = install({ cancelOrder, cancelOrdersByOid });
    service.placeLimitOrder.mockReturnValueOnce(ack.promise);
    const placing = trades.getState().placeLimitOrderAtPrice(limit);
    await vi.waitFor(() => expect(service.placeLimitOrder).toHaveBeenCalledOnce());
    const pending = orders.getState().getAllOrders(symbol)[0];
    const cancelling = mode === 'all'
      ? trades.getState().cancelAllOrders(symbol)
      : trades.getState().cancelOrder(symbol, pending.oid);
    orders.getState().updateOrdersFromGlobalPoll([]);
    expect(orders.getState().getAllOrders(symbol)[0].isPendingCancellation).toBe(true);
    expect(toast.success).not.toHaveBeenCalled();
    ack.resolve(resting);
    await Promise.all([placing, cancelling]);
    if (mode === 'all') expect(cancelOrdersByOid).toHaveBeenCalledWith(service.metadata, ['999']);
    else expect(cancelOrder).toHaveBeenCalledWith(symbol, 999, service.metadata);
    expect(orders.getState().getAllOrders(symbol)).toEqual([]);
  });

  it('keeps failed cancellations visible and clears their pending flags', async () => {
    const response = { response: { data: { statuses: ['success', { error: 'rejected' }] } } };
    install({ cancelOrdersByOid: async () => ({ response, attemptedOids: ['7', '8'] }) });
    orders.getState().updateOrdersFromGlobalPoll([stop, target] as any);
    await expect(trades.getState().cancelAllOrders(symbol)).rejects.toThrow(/8/);
    expect(orders.getState().orders.BTC).toMatchObject([{ oid: '8', isPendingCancellation: false }]);
    expect(orders.getState().pendingCancellations.size).toBe(0);
  });

  it('treats an immediate fill as success without displaying a resting order', async () => {
    const service = install();
    service.placeLimitOrder.mockResolvedValueOnce(filled);
    await trades.getState().placeLimitOrderAtPrice(limit);
    expect(toast.success).toHaveBeenCalledWith('Order filled');
    expect(toast.error).not.toHaveBeenCalled();
    expect(orders.getState().getAllOrders(symbol)).toHaveLength(0);
  });

  it.each(['smLong', 'smShort', 'bigLong', 'bigShort'] as const)('protects actual %s fills and reports rejected stops', async action => {
    const service = install({ placeMarketBuy: async () => filled, placeMarketSell: async () => filled });
    service.placeStopLoss.mockRejectedValueOnce(new Error('rejected'));
    await expect(trades.getState()[action](params)).rejects.toThrow(/filled .*Stop loss unconfirmed/);
    expect(service.placeTakeProfit).toHaveBeenCalledWith(expect.objectContaining({ size: '0.25' }), service.metadata);
    expect(orders.getState().getAllOrders(symbol)).toMatchObject([{ orderType: 'tp', oid: '999' }]);
  });

  it('does not send exits for a rejected market entry', async () => {
    const service = install({ placeMarketBuy: vi.fn().mockRejectedValue(new Error('rejected')) });
    await expect(trades.getState().smLong(params)).rejects.toThrow();
    expect(service.placeStopLoss).not.toHaveBeenCalled();
    expect(service.placeTakeProfit).not.toHaveBeenCalled();
    expect(orders.getState().getAllOrders(symbol)).toEqual([]);
  });
});

describe('protection and sizing', () => {
  it('modifies only the stop and preserves both exits on rejection', async () => {
    const modifyStopLoss = vi.fn().mockRejectedValue(new Error('rejected'));
    const cancelOrder = vi.fn();
    install({ modifyStopLoss, cancelOrder, getOpenOrders: async () => [target, stop],
      getOpenPositions: async () => [{ position: { coin: symbol, szi: '1', entryPx: '90' } }] });
    orders.getState().updateOrdersFromGlobalPoll([target, stop] as any);
    await expect(trades.getState().moveStopLoss({ coin: symbol, percentage: 50 })).rejects.toThrow('rejected');
    expect(modifyStopLoss).toHaveBeenCalledWith(7, expect.objectContaining({ triggerPrice: '95.00' }), expect.anything());
    expect(cancelOrder).not.toHaveBeenCalled();
    expect(orders.getState().getAllOrders(symbol).map(o => o.oid)).toEqual(['8', '7']);
  });

  it('distinguishes profit-protecting stops and breakeven stops from targets and entries', () => {
    const position = { side: 'long', entryPrice: 100 } as any;
    for (const triggerPx of ['100', '105']) {
      const order = mapHyperliquidOrder({ ...stop, triggerPx } as any);
      expect(isTpFor(order, position)).toBe(false);
      expect(isSlFor(order, position)).toBe(true);
    }
    expect(isTpFor(mapHyperliquidOrder(target as any), position)).toBe(true);
    expect(isEntryOrder(mapHyperliquidOrder({ ...stop, reduceOnly: false, isPositionTpsl: false } as any))).toBe(true);
  });

  it('shows the unfilled part of a partially filled order', () => {
    expect(mapHyperliquidOrder({ oid: 9, coin: symbol, side: 'B', sz: '4', origSz: '10', limitPx: '90' } as any).size).toBe(4);
  });

  it.each(['buyCloud', 'sellCloud'] as const)('caps all five entries at the total %s budget', async action => {
    const { wallet } = wireService();
    wallet.order.mockResolvedValueOnce({ response: { data: {
      statuses: Array.from({ length: 7 }, (_, oid) => ({ resting: { oid: oid + 1 } })),
    } } });
    await trades.getState()[action](params);
    const batch = wallet.order.mock.calls[0][0].orders;
    const entries = batch.filter((o: any) => !o.r);
    expect(entries).toHaveLength(5);
    const total = entries.reduce((sum: number, o: any) => sum + o.p * o.s, 0);
    expect(total).toBeGreaterThan(99);
    expect(total).toBeLessThanOrEqual(100);
    await expect(trades.getState()[action]({ ...params, percentage: 4 })).rejects.toThrow(/five/);
    expect(wallet.order).toHaveBeenCalledOnce();
  });

  it('keeps accepted cloud legs visible when the stop is rejected', async () => {
    const { wallet } = wireService();
    wallet.order.mockResolvedValueOnce({ response: { data: {
      statuses: Array.from({ length: 7 }, (_, index) =>
        index === 5 ? { error: 'rejected' } : { resting: { oid: index + 1 } }),
    } } });
    await expect(trades.getState().buyCloud(params)).rejects.toThrow(/Stop loss/);
    expect(orders.getState().orders.BTC).toHaveLength(6);
    expect(orders.getState().optimisticOrders.BTC).toBeUndefined();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('lets cloud stops fill past the trigger and keeps targets at their price', async () => {
    const { wallet } = wireService();
    await trades.getState().buyCloud(params).catch(() => {});
    const [sl, tp] = wallet.order.mock.calls[0][0].orders.slice(-2);
    expect(sl).toMatchObject({ p: '82.800', t: { trigger: { tpsl: 'sl', triggerPx: '92.000' } } });
    expect(tp).toMatchObject({ p: '102.00', t: { trigger: { tpsl: 'tp', triggerPx: '102.00' } } });
  });

  it('keeps closing the remaining positions after one fails', async () => {
    install();
    const closePosition = vi.fn(async ({ symbol: coin }: { symbol: string }) => {
      if (coin === 'ETH') throw new Error('rejected');
    });
    trades.setState({ closePosition });
    await expect(trades.getState().closePositions(['BTC', 'ETH', 'SOL'])).resolves.toEqual(['ETH']);
    expect(closePosition.mock.calls.map(([call]) => call.symbol)).toEqual(['BTC', 'ETH', 'SOL']);
  });

  it('stops closing positions when the account changes', async () => {
    install();
    const closePosition = vi.fn(async () => { install(); });
    trades.setState({ closePosition });
    await expect(trades.getState().closePositions(['BTC', 'ETH'])).resolves.toEqual(['ETH']);
    expect(closePosition).toHaveBeenCalledOnce();
  });

  it('sends one reduce-only stop modification for the exact order ID', async () => {
    const { service, wallet } = wireService();
    const batchModify = vi.fn().mockResolvedValue(resting);
    Object.assign(wallet, { batchModify });
    await service.modifyStopLoss(42, { coin: symbol, triggerPrice: '95', size: '1', isBuy: false },
      await service.getMetadataCache(symbol));
    expect(batchModify.mock.calls[0][0].modifies).toMatchObject([{
      oid: 42, order: { r: true, b: false, p: '85.500', s: '1', t: { trigger: { tpsl: 'sl', triggerPx: '95' } } },
    }]);
    expect(wallet.order).not.toHaveBeenCalled();
  });

  it('honors desktop flags on the final order payload', async () => {
    const { wallet } = wireService();
    await placeOrder({ symbol, side: 'sell', size: 1, type: 'market', reduceOnly: true });
    await placeOrder({ symbol, side: 'buy', size: 1, type: 'limit', price: 100, tif: 'Alo' });
    expect(wallet.order.mock.calls[0][0].orders[0].r).toBe(true);
    expect(wallet.order.mock.calls[1][0].orders[0].t.limit.tif).toBe('Alo');
  });

  it.each([['buy', '100.50'], ['sell', '99.500']] as const)('prices a desktop market %s to cross the book', async (side, price) => {
    const { wallet } = wireService();
    expect(await placeOrder({ symbol, side, size: 1, type: 'market' })).toMatchObject({ ok: true });
    expect(Number(wallet.order.mock.calls[0][0].orders[0].p)).toBe(Number(price));
  });

  it('fetches a live price for a desktop market order when the stream has stopped', async () => {
    const { service, wallet } = wireService();
    prices.setState({ prices: { BTC: 100 }, lastUpdate: 0 });
    vi.spyOn(service, 'getAllMids').mockResolvedValue({ BTC: '200' });
    await placeOrder({ symbol, side: 'buy', size: 1, type: 'market' });
    expect(Number(wallet.order.mock.calls[0][0].orders[0].p)).toBe(201);
  });

  it('stops placement after failed leverage updates and distinguishes margin modes', async () => {
    const { service, wallet } = wireService();
    wallet.updateLeverage.mockRejectedValueOnce(new Error('leverage rejected'));
    await expect(trades.getState().placeLimitOrderAtPrice(limit)).rejects.toThrow('leverage rejected');
    expect(wallet.order).not.toHaveBeenCalled();
    const meta = await service.getMetadataCache(symbol);
    await service.setLeverage(symbol, 2, meta);
    await service.setLeverage(symbol, 2, meta, false);
    expect(wallet.updateLeverage).toHaveBeenCalledTimes(3);
  });

  it('caps leverage at the maximum for the coin', async () => {
    const { service, wallet } = wireService();
    const meta = { coinIndex: 0, sizeDecimals: 3, maxLeverage: 3, timestamp: 0 };
    await service.setLeverage(symbol, 10, meta);
    await service.setLeverage(symbol, 10, meta);
    expect(wallet.updateLeverage.mock.calls).toEqual([[{ asset: 0, isCross: true, leverage: 3 }]]);
    expect(toast).toHaveBeenCalledOnce();
    await service.setLeverage(symbol, 2, meta);
    expect(wallet.updateLeverage).toHaveBeenLastCalledWith({ asset: 0, isCross: true, leverage: 2 });
  });

  it('isolates balance caches by service and address', async () => {
    const first = { getAccountBalance: vi.fn(async user => user ?? 'first') } as any;
    const second = { getAccountBalance: async () => 'second' } as any;
    expect(await accountCache.getBalance(first)).toBe('first');
    expect(await accountCache.getBalance(first, 'other')).toBe('other');
    expect(await accountCache.getBalance(second)).toBe('second');
  });
});
