import { FORECAST_HORIZON, type ForecastFanPoint } from './forecast';

type Quote = { time: number; close: number };
type Observation = { origin: number; anchor: number; prediction: number };

export interface ForecastScore {
  windows: number;
  calls: number;
  hits: number;
  errorBp: number;
  flatErrorBp: number;
}

// One instance per mounted symbol and interval. Store only the most recent
// near-close prediction per origin. Never reconstruct a call from historical
// candles, which do not contain the contemporaneous trade and depth signals.
export function createForecastScorer(intervalMs: number) {
  const pending = new Map<number, Observation>();
  let lastTime = -Infinity;
  const totals: ForecastScore = { windows: 0, calls: 0, hits: 0, errorBp: 0, flatErrorBp: 0 };

  return (bars: Quote[], tip: ForecastFanPoint | undefined, now: number): ForecastScore | undefined => {
    const current = bars.at(-1);
    if (!current || current.time < lastTime || current.time > now) return;
    let changed = false;
    if (current.time > lastTime) {
      lastTime = current.time;
      for (const [target, sample] of pending) {
        // A new candle confirms the target close. Never score a forming bar.
        if (target >= current.time) continue;
        pending.delete(target);
        const index = bars.length - 1 - (current.time - target) / intervalMs;
        if (!Number.isInteger(index) || index < FORECAST_HORIZON) continue;
        const path = bars.slice(index - FORECAST_HORIZON, index + 1);
        if (path.some((bar, i) => bar.time !== sample.origin + i * intervalMs ||
            !Number.isFinite(bar.close) || bar.close <= 0)) continue;
        const actual = bars[index].close;
        const { prediction, anchor } = sample;
        totals.windows++;
        totals.errorBp += Math.abs(Math.log(actual / prediction)) * 1e4;
        totals.flatErrorBp += Math.abs(Math.log(actual / anchor)) * 1e4;
        if (prediction !== anchor && actual !== anchor) {
          totals.calls++;
          if ((prediction > anchor) === (actual > anchor)) totals.hits++;
        }
        changed = true;
      }
    }

    const remaining = current.time + intervalMs - now;
    const target = current.time + intervalMs * FORECAST_HORIZON;
    if (remaining > 0 && remaining <= 10_000 && tip?.time === target &&
        Number.isFinite(tip.median) && tip.median > 0 && Number.isFinite(current.close) && current.close > 0) {
      pending.set(target, { origin: current.time, anchor: current.close, prediction: tip.median });
    }
    if (changed) return { ...totals };
  };
}
