import { describe, expect, it } from 'vitest';
import {
  calculateForecastFan, createForecastCalibrator, displayForecast, tuneForecastFromCandles,
} from '@/lib/forecast';
import { computeScannerBias, computeTradeFlow, liveBookBias } from '@/lib/indicators';

const intervalMs = 60_000;
function history(count = 300, interval = intervalMs) {
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + Math.sin(i / 3) + 0.01 * i;
    return { time: i * interval, close, high: close + 0.25, low: close - 0.25 };
  });
}

describe('Forecast overlay', () => {
  it('calibrates each horizon from completed outcomes and excludes the forming bar', () => {
    const bars = history();
    const fit = tuneForecastFromCandles(bars.slice(0, -1))!;
    expect(fit.through).toBe(bars.at(-2)!.time);
    expect(fit.steps).toHaveLength(10);
    expect(fit.steps[0].samples).toBe(299 - 60 - 1);
    expect(fit.steps[9].samples).toBe(299 - 60 - 10);
    expect(calculateForecastFan(bars, { intervalMs })).toEqual(
      calculateForecastFan(bars, { intervalMs, calibration: fit }),
    );
    const laterFit = tuneForecastFromCandles(bars);
    expect(calculateForecastFan(bars, { intervalMs, calibration: laterFit })).toEqual(
      calculateForecastFan(bars, { intervalMs, calibration: null }),
    );
  });

  it('reuses calibration across ticks and invalidates on a correction or a new bar', () => {
    const bars = history(1300);
    const calibrate = createForecastCalibrator();
    const fit = calibrate(bars, intervalMs)!;
    expect(fit.steps[9].samples).toBe(1200 - 60 - 10);
    bars[1299] = { ...bars[1299], high: 200 };
    expect(calibrate(bars, intervalMs)).toBe(fit);
    bars[800] = { ...bars[800], high: 200 };
    const updated = calibrate(bars, intervalMs)!;
    expect(updated).not.toBe(fit);
    expect(updated).toEqual(tuneForecastFromCandles(bars.slice(0, -1)));
    expect(updated.steps).not.toEqual(fit.steps);
    bars.push({ ...bars[1299], time: 1300 * intervalMs });
    expect(calibrate(bars, intervalMs)?.through).toBe(bars[1299].time);
    expect(calibrate(bars, intervalMs * 5)).toBeNull();
  });

  it('keeps a neutral center and nested, non-shrinking log ranges for ten candles', () => {
    const bars = history();
    const last = bars.at(-1)!;
    const fan = calculateForecastFan(bars, { intervalMs });
    expect(fan).toHaveLength(10);
    fan.forEach((p, i) => {
      expect(p.time).toBe(last.time + (i + 1) * intervalMs);
      expect(p.median).toBe(last.close);
      expect(p.lower2).toBeGreaterThan(0);
      expect(p.lower2).toBeLessThanOrEqual(p.lower1);
      expect(p.lower1).toBeLessThan(p.median);
      expect(p.upper1).toBeGreaterThan(p.median);
      expect(p.upper2).toBeGreaterThanOrEqual(p.upper1);
      if (i) expect(p.upper2).toBeGreaterThanOrEqual(fan[i - 1].upper2);
    });
  });

  it('resets at gaps and malformed candles without splicing older prices into returns', () => {
    const bars = history();
    const gap = [...bars.slice(0, -10), ...bars.slice(-9)];
    expect(tuneForecastFromCandles(gap)).toBeNull();
    expect(calculateForecastFan(gap, { intervalMs })).toEqual(calculateForecastFan(bars.slice(-9), { intervalMs }));
    bars[295].close = NaN;
    expect(calculateForecastFan(bars, { intervalMs })).toEqual([]);
    bars[299].close = 0;
    expect(calculateForecastFan(bars, { intervalMs })).toEqual([]);
    expect(calculateForecastFan([], { intervalMs })).toEqual([]);
    expect(calculateForecastFan(history(), { intervalMs, horizon: Infinity })).toEqual([]);
  });

  it('handles a flat market without inventing a price move', () => {
    const flat = history().map(b => ({ ...b, close: 10, low: 10, high: 10 }));
    const fan = calculateForecastFan(flat, { intervalMs, biases: { obImb: 1 } });
    expect(fan).toHaveLength(10);
    expect(fan.every(p => p.upper2 === 10 && p.lower2 === 10 && p.median === 10)).toBe(true);
  });

  it('limits book and trade shocks across horizons and attenuates them on longer intervals', () => {
    const biases = { flowImb: 1, toxicity: 1, obImb: 1, btcObImb: 1 };
    const bars = history();
    const last = bars.at(-1)!.close;
    const fan = calculateForecastFan(bars, { intervalMs, biases });
    const hourly = calculateForecastFan(history(300, intervalMs * 60), { intervalMs: intervalMs * 60, biases });
    expect(fan[9].median).toBeGreaterThan(last);
    expect(fan[9].median).toBeLessThan(fan[0].median);
    expect(hourly[0].median).toBeLessThan(fan[0].median);
    expect(calculateForecastFan(bars, { intervalMs, biases: { obImb: NaN } })[0].median).toBe(last);
    const inverted = displayForecast(fan, 100);
    expect(inverted[0].median).toBe(200 - fan[0].median);
    expect(inverted[0].upper2).toBe(200 - fan[0].lower2);
    expect(inverted[0].lower1).toBe(200 - fan[0].upper1);
  });
});

describe('Live forecast inputs', () => {
  it('decays one-sided flow and rejects stale, future and invalid trades', () => {
    const trade = { time: 1000, price: 10, size: 1, side: 'buy' as const, priceFormatted: '10', sizeFormatted: '1' };
    const flow = (now: number) => computeTradeFlow([trade], 50, 5, now).imbalance;
    expect(flow(1000)).toBe(1);
    expect(flow(6000)).toBeCloseTo(0.5);
    expect(flow(32000)).toBe(0);
    expect(flow(999)).toBe(0);
    expect(computeTradeFlow([{ ...trade, size: NaN }], 50, 5, 1000).toxicity).toBe(0);
  });

  it('rejects crossed and expired books and fades valid depth', () => {
    const book = {
      time: 1000, bestBid: 99, bestAsk: 101,
      bids: [{ price: 99, size: 3, total: 3 }], asks: [{ price: 101, size: 1, total: 1 }],
    };
    expect(liveBookBias(book, 1000)).toBeCloseTo(0.5);
    expect(liveBookBias(book, 3500)).toBeCloseTo(0.25);
    expect(liveBookBias(book, 6000)).toBe(0);
    expect(liveBookBias({ ...book, bestBid: 102 }, 1000)).toBe(0);
  });

  it('preserves age-based weighting when only one scanner signal is present', () => {
    const score = (barsAgo: number) => computeScannerBias(undefined, [{ alignmentType: 'bearish', barsAgo }]);
    expect(score(0)).toBeCloseTo(-0.4);
    expect(score(10)).toBeCloseTo(-0.2);
    expect(score(20)).toBe(0);
  });
});
