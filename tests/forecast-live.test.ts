import { describe, expect, it } from 'vitest';
import { aggregate1mTo5m } from '@/lib/candle-aggregator';
import { createForecastScorer } from '@/lib/forecast-score';
import { computeTradeFlow, detectDivergence, liveScannerBias } from '@/lib/indicators';

const minute = 60_000;
const bars = Array.from({ length: 24 }, (_, i) => ({
  time: i * minute, close: i === 10 ? 102 : 100, open: 100, high: 103, low: 99, volume: 1,
}));
const tip = (origin: number, median: number) => ({
  time: (origin + 10) * minute, median, upper1: 103, upper2: 104, lower1: 97, lower2: 96,
});

describe('Live forecast scoring', () => {
  it('locks the last near-close prediction and waits for the target to close', () => {
    const observe = createForecastScorer(minute);
    const origin = bars.slice(0, 1);
    observe(origin, tip(0, 99), 51_000);
    observe(origin, tip(0, 101), 59_000);
    observe(origin, tip(0, 103), 60_000);
    expect(observe(bars.slice(0, 11), undefined, 10 * minute)).toBeUndefined();
    const result = observe(bars.slice(0, 12), undefined, 11 * minute)!;
    expect(result).toMatchObject({ windows: 1, calls: 1, hits: 1 });
    expect(result.errorBp).toBeCloseTo(1e4 * Math.log(102 / 101));
    expect(result.flatErrorBp).toBeCloseTo(1e4 * Math.log(102 / 100));
    expect(observe(bars.slice(0, 12), undefined, 11 * minute)).toBeUndefined();
  });

  it('skips gaps, early samples and targets on the wrong interval', () => {
    for (const [submitted, now, history] of [
      [tip(0, 101), 58_000, bars.filter((_, i) => i !== 4)],
      [tip(0, 101), 15_000, bars],
      [tip(1, 101), 58_000, bars],
    ] as const) {
      const observe = createForecastScorer(minute);
      observe(bars.slice(0, 1), submitted, now);
      expect(observe(history, undefined, 23 * minute)).toBeUndefined();
    }
  });

  it('settles multiple outstanding predictions and excludes ties from direction counts', () => {
    const observe = createForecastScorer(minute);
    observe(bars.slice(0, 1), tip(0, 99), 59_000);
    observe(bars.slice(0, 2), tip(1, 101), 119_000);
    observe(bars.slice(0, 3), tip(2, 100), 179_000);
    expect(observe(bars, undefined, 23 * minute)).toMatchObject({ windows: 3, hits: 0, calls: 1 });
  });
});

describe('Live forecast alignment', () => {
  it('uses the latest valid trades from an oldest-first burst without changing their order', () => {
    const trades = [200, 300, 400, 500].map(time => ({
      time, price: 100, side: time > 200 ? 'buy' as const : 'sell' as const,
      priceFormatted: '100', sizeFormatted: '1', size: 1,
    }));
    expect(computeTradeFlow(trades, 2, 5, 400).imbalance).toBe(1);
    expect(trades.map(t => t.time)).toEqual([200, 300, 400, 500]);
  });

  it('keeps five-minute scanner bars aligned as the one-minute window moves or loses a bar', () => {
    const full = aggregate1mTo5m(bars.slice(2));
    expect(full.map(b => b.time / minute)).toEqual([5, 10, 15, 20]);
    expect(full.map(b => b.volume)).toEqual([5, 5, 5, 4]);
    expect(aggregate1mTo5m(bars.filter((_, i) => i !== 8)).map(b => b.time / minute))
      .toEqual([0, 10, 15, 20]);
  });

  it('orders bullish and bearish divergences together and tracks the confirming RSI pivot', () => {
    const pivots = [
      { index: 2, price: 90, type: 'low' as const, time: 2 },
      { index: 6, price: 85, type: 'low' as const, time: 6 },
      { index: 9, price: 110, type: 'high' as const, time: 9 },
      { index: 15, price: 115, type: 'high' as const, time: 15 },
    ];
    const rsi = pivots.map(({ index, type }, i) => ({
      value: [20, 30, 80, 70][i], index: index + 1, type, time: index + 1,
    }));
    const signals = detectDivergence(pivots, rsi, []);
    expect(signals.map(s => s.type)).toEqual(['bullish', 'bearish']);
    expect(signals.at(-1)?.rsiEndTime).toBe(16);
  });

  it('ages confirmed divergences from confirmation rather than the old pivot or the latest rescan', () => {
    const confirmedAt = 20 * minute;
    const scan = {
      matchedAt: confirmedAt,
      divergences: [{
        timeframe: '1m' as const, type: 'bullish' as const, confirmedAt,
        startTime: minute, endTime: 4 * minute, startPriceValue: 100, endPriceValue: 98,
        startRsiValue: 20, endRsiValue: 30,
      }],
    };
    expect(liveScannerBias(scan, undefined, '1m', confirmedAt)).toBeCloseTo(0.6);
    expect(liveScannerBias(scan, undefined, '5m', confirmedAt)).toBe(0);
    expect(liveScannerBias({ ...scan, matchedAt: confirmedAt - 1 }, undefined, '1m', confirmedAt)).toBe(0);
    const later = confirmedAt + 3 * minute;
    expect(liveScannerBias({ ...scan, matchedAt: later }, undefined, '1m', later)).toBe(0);
  });

  it('rejects a fresh EMA scan of a stale candle', () => {
    const scan = {
      matchedAt: 5 * minute,
      emaAlignments: [{ timeframe: '1m' as const, sourceTime: minute, alignmentType: 'bullish' as const,
        barsAgo: 0, ema1: 100, ema2: 99, ema3: 98 }],
    };
    expect(liveScannerBias(undefined, scan, '1m', scan.matchedAt)).toBe(0);
  });
});
