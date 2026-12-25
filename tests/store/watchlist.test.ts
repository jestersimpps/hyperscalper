import { beforeEach, describe, expect, it, vi } from 'vitest';
import toast from 'react-hot-toast';
import { useWatchlistStore as watchlist } from '@/stores/useWatchlistStore';

const A = '0xaaaaaaaaaa';
const B = '0xbbbbbbbbbb';
const position = { position: { coin: 'BTC', szi: '1', entryPx: '100', positionValue: '100', unrealizedPnl: '5' } };
const order = { oid: 1, coin: 'BTC', side: 'B', sz: '1', origSz: '1', limitPx: '90', isTrigger: false };
const oldFill = { coin: 'BTC', side: 'buy', size: 1, price: 1, startPosition: 0, closedPnl: 0, fee: 0, tid: 1 };

function createService() {
  return {
    getOpenPositions: vi.fn().mockResolvedValue([position]),
    getOpenOrders: vi.fn().mockResolvedValue([order]),
    getLatestUserFills: vi.fn().mockResolvedValue([{ ...oldFill, time: 1 }, { ...oldFill, tid: 2, time: Date.now() }]),
    getAccountBalance: vi.fn().mockResolvedValue({ accountValue: '1000' }),
  };
}

let service: ReturnType<typeof createService>;
const refresh = (address = A) => watchlist.getState().fetchWalletData(address);
const data = (address = A) => watchlist.getState().walletData.get(address);
const alerts = () => [toast, toast.success, toast.error].flatMap(t => vi.mocked(t).mock.calls.map(c => String(c[0])));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  service = createService();
  watchlist.setState({
    ...watchlist.getInitialState(), walletData: new Map(), service: service as any,
    watchedWallets: [A, B].map(address => ({ address, addedAt: 0, isFollowed: true })),
  });
});

describe('watchlist refreshes', () => {
  it('keeps earlier data and stays quiet when requests fail', async () => {
    await refresh();
    const before = data();
    Object.values(service).forEach(request => request.mockRejectedValueOnce(new Error('offline')));
    await refresh();
    expect(alerts()).toEqual([]);
    expect(data()).toMatchObject({
      positions: [position], orders: [order], balance: before!.balance,
      statistics: before!.statistics, recentFills: before!.recentFills, changeHistory: [],
    });
    expect(watchlist.getState().watchedWallets[0].isLoading).toBe(false);
  });

  it('still reports a position that really closed', async () => {
    await refresh();
    service.getOpenPositions.mockResolvedValueOnce([]);
    await refresh();
    expect(alerts()).toEqual([expect.stringContaining('closed LONG BTC')]);
  });

  it('does not use a failed first request as the baseline', async () => {
    service.getOpenPositions.mockRejectedValueOnce(new Error('offline'));
    await refresh();
    expect(data()).toBeUndefined();
    await refresh();
    expect(alerts()).toEqual([]);
    expect(data()!.positions).toHaveLength(1);
  });

  it('keeps results and edits from overlapping refreshes', async () => {
    const both = Promise.all([refresh(A), refresh(B), refresh(A)]);
    watchlist.getState().updateNickname(A, 'whale');
    await both;
    expect([...watchlist.getState().walletData.keys()].sort()).toEqual([A, B]);
    expect(watchlist.getState().watchedWallets.map(w => [w.nickname, w.isLoading])).toEqual([['whale', false], [undefined, false]]);
    expect(service.getOpenPositions).toHaveBeenCalledTimes(2);
  });

  it('does not bring back a wallet removed during a refresh', async () => {
    const pending = refresh();
    watchlist.getState().removeWallet(A);
    await pending;
    expect(data()).toBeUndefined();
  });

  it('counts only the last 30 days in the statistics', async () => {
    await refresh();
    expect(data()!.recentFills.map(f => f.tid)).toEqual([2]);
  });
});
