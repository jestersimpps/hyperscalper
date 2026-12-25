import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupFillsByPosition } from '@/lib/trade-grouping-utils';
import { parseLocalDateKey, toLocalDateKey } from '@/lib/time-utils';
import { useUserFillsStore as history } from '@/stores/useUserFillsStore';
import type { UserFill } from '@/types';

let nextId = 0;
const fill = (side: UserFill['side'], size: number, startPosition: number, extra: Partial<UserFill> = {}): UserFill => {
  nextId += 1;
  return { coin: 'BTC', side, size, startPosition, price: 100, time: nextId, closedPnl: 0, fee: 0, tid: nextId, ...extra } as UserFill;
};

describe('trade grouping', () => {
  it('separates a carried-over position from the next trade', () => {
    const groups = groupFillsByPosition([
      fill('sell', 1, 1, { price: 150, closedPnl: 50 }),
      fill('buy', 1, 0, { price: 150 }),
      fill('sell', 1, 1, { price: 130, closedPnl: -20 }),
    ]);
    expect(groups.map(g => [g.side, g.totalPnl, g.averageEntry, g.totalQuantity, g.fills.length])).toEqual([
      ['long', -20, 150, 1, 2],
      ['long', 50, 100, 1, 1],
    ]);
  });

  it('recovers the entry price of a carried-over short', () => {
    const [group] = groupFillsByPosition([fill('buy', 2, -2, { price: 90, closedPnl: 20 })]);
    expect(group).toMatchObject({ side: 'short', averageEntry: 100, totalQuantity: 2 });
  });

  it('splits a fill that reverses the position', () => {
    const groups = groupFillsByPosition([
      fill('buy', 1, 0),
      fill('sell', 3, 1, { price: 110, closedPnl: 10, fee: 3 }),
      fill('buy', 2, -2, { price: 100, closedPnl: 20 }),
    ]);
    expect(groups.map(g => [g.side, g.totalPnl, g.totalFees, g.totalQuantity])).toEqual([
      ['short', 20, 2, 2],
      ['long', 10, 1, 1],
    ]);
  });

  it('keeps decimal position sizes together until fully closed', () => {
    const groups = groupFillsByPosition([
      fill('buy', 0.1, 0),
      fill('buy', 0.2, 0.1),
      fill('sell', 0.3, 0.3, { closedPnl: 5 }),
      fill('buy', 0.1, 0),
      fill('sell', 0.1, 0.1, { closedPnl: 1 }),
    ]);
    expect(groups.map(g => g.fills.length)).toEqual([2, 3]);
  });

  it('handles fills from the same millisecond in the newest-first order the store keeps', () => {
    const groups = groupFillsByPosition([
      fill('buy', 1, 0, { time: 30 }),
      fill('sell', 0.1, 0.3, { time: 20 }),
      fill('sell', 0.2, 0.2, { time: 20 }),
      fill('buy', 0.3, 0, { time: 10 }),
    ]);
    expect(groups.map(g => [g.side, g.fills.length])).toEqual([['long', 1], ['long', 3]]);
  });
});

describe('history requests', () => {
  it('reports a failed request instead of an empty history', async () => {
    history.getState().setService({ getUserFillsByTime: vi.fn().mockRejectedValue(new Error('offline')) } as any);
    await history.getState().fetchSelectedDateFills();
    expect(history.getState()).toMatchObject({ error: 'offline', loading: false });
    await history.getState().fetchMonthFills();
    expect(history.getState()).toMatchObject({ error: 'offline', loading: false });
  });

  it('ignores a slow response for a day that is no longer selected', async () => {
    const slow = Promise.withResolvers<UserFill[]>();
    const getUserFillsByTime = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValueOnce([fill('sell', 1, 0)]);
    history.getState().setService({ getUserFillsByTime } as any);
    const first = history.getState().fetchSelectedDateFills();
    history.getState().goToPreviousDay();
    await history.getState().fetchSelectedDateFills();
    slow.resolve([fill('buy', 1, 0)]);
    await first;
    expect(history.getState().fills.map(f => f.side)).toEqual(['sell']);
  });
});

describe('month navigation', () => {
  it.each([
    ['goToPreviousMonth', new Date(2026, 11, 31), '2026-11-01'],
    ['goToPreviousMonth', new Date(2026, 2, 29), '2026-02-01'],
    ['goToPreviousMonth', new Date(2026, 0, 31), '2025-12-01'],
    ['goToNextMonth', new Date(2026, 0, 31), '2026-02-01'],
    ['goToNextMonth', new Date(2026, 11, 31), '2027-01-01'],
  ] as const)('%s from %s', (step, from, expected) => {
    history.setState({ selectedMonth: from });
    history.getState()[step]();
    expect(toLocalDateKey(history.getState().selectedMonth)).toBe(expected);
  });
});

describe.each(['Asia/Singapore', 'America/New_York', 'UTC'])('calendar days in %s', (zone) => {
  beforeEach(() => { vi.stubEnv('TZ', zone); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('files a fill under the local day it happened on', async () => {
    const early = new Date(2026, 11, 25, 0, 30);
    const late = new Date(2026, 11, 25, 23, 30);
    const getUserFillsByTime = vi.fn().mockResolvedValue([early, late].map(d => fill('buy', 1, 0, { time: d.getTime() })));
    history.getState().setService({ getUserFillsByTime } as any);
    await history.getState().fetchMonthFills();
    expect(history.getState().dailySummaries.map(s => [s.date, s.fillCount])).toEqual([['2026-12-25', 2]]);
    expect(toLocalDateKey(new Date(2026, 11, 25))).toBe('2026-12-25');
    expect(parseLocalDateKey('2026-12-25').getDate()).toBe(25);
  });
});
