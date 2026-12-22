// All prices stay in exchange coordinates until the chart renders them.
type Bar = { time: number; close: number; high: number; low: number };
export const FORECAST_HORIZON = 10;
const HISTORY = 1200;
const WARMUP = 60;

export interface ForecastFanPoint {
  time: number;
  median: number;
  upper1: number;
  lower1: number;
  upper2: number;
  lower2: number;
}

export interface ForecastBiasInputs {
  obImb: number;
  flowImb: number;
  scannerBias: number;
  toxicity: number;
  btcObImb: number;
}

interface Step {
  inner: number;
  outer: number;
  samples: number;
}

export interface ForecastCalibration {
  intervalMs: number;
  through: number;
  steps: Step[];
}

export interface ForecastFanOptions {
  intervalMs: number;
  horizon?: number;
  // null explicitly selects the cold-start model.
  calibration?: ForecastCalibration | null;
  biases?: Partial<ForecastBiasInputs>;
}

function clip(x: number, limit = 1) {
  return Number.isFinite(x) ? Math.max(-limit, Math.min(limit, x)) : 0;
}

function valid(bar: Bar) {
  return Number.isFinite(bar.time) && Number.isFinite(bar.close) && bar.close > 0 &&
    Number.isFinite(bar.high) && bar.high >= bar.close && bar.low > 0 && bar.low <= bar.close;
}

function startOfRun(bars: Bar[], end: number, intervalMs: number, maxLength: number) {
  let i = end;
  while (i > 0 && end - i + 1 < maxLength && valid(bars[i - 1]) &&
    bars[i].time - bars[i - 1].time === intervalMs) i--;
  return i;
}

// Mix close movement and intrabar range. Using absolute moves limits the
// influence of a single large print. The two timescales react at different speeds.
function oneBarScale(bar: Bar, previous: Bar) {
  const move = Math.abs(Math.log(bar.close / previous.close));
  const range = Math.log(bar.high / bar.low);
  return Math.sqrt(Math.PI / 2) * (move + range / 2) / 2;
}

function volatility(scales: number[], end: number) {
  const first = Math.max(0, end - WARMUP + 1);
  let fast = scales[first];
  let slow = fast;
  for (let i = first + 1; i <= end; i++) {
    fast = 0.85 * fast + 0.15 * scales[i];
    slow = 0.96 * slow + 0.04 * scales[i];
  }
  return (fast + slow) / 2;
}

function width(errors: number[], probability: number, fallback: number, h: number) {
  if (!errors.length) return fallback;
  const rank = Math.min(errors.length - 1, Math.ceil((errors.length + 1) * probability) - 1);
  const weight = errors.length / (errors.length + 20 * h);
  return (1 - weight) * fallback + weight * errors[rank];
}

// Each realized move is normalized by volatility available at its origin.
// Live order books, trades and scanner events have no historical equivalents
// in OHLCV data and never enter this fit.
export function tuneForecastFromCandles(
  closed: Bar[], horizon = FORECAST_HORIZON, intervalMs = (closed.at(-1)?.time ?? 0) - (closed.at(-2)?.time ?? 0),
): ForecastCalibration | null {
  const end = closed.length - 1;
  if (end < WARMUP || !valid(closed[end]) || !(intervalMs > 0) ||
      !Number.isInteger(horizon) || horizon < 1 || horizon > 100) return null;
  const start = startOfRun(closed, end, intervalMs, HISTORY);
  if (end - start < WARMUP + 4 * horizon) return null;
  const first = start + WARMUP;
  const scales = Array.from({ length: end - start }, (_, i) => oneBarScale(closed[start + i + 1], closed[start + i]));
  const sigmas = Array.from({ length: end - first + 1 }, (_, i) => volatility(scales, WARMUP - 1 + i));
  const steps: Step[] = [];
  for (let h = 1; h <= horizon; h++) {
    const errors: number[] = [];
    const root = Math.sqrt(h);
    for (let i = 0; i + h < sigmas.length; i++) {
      if (!(sigmas[i] > 0)) continue;
      const change = Math.log(closed[first + i + h].close / closed[first + i].close);
      errors.push(Math.abs(change) / (sigmas[i] * root));
    }
    errors.sort((a, b) => a - b);
    steps.push({
      inner: width(errors, 0.68, 1, h),
      outer: width(errors, 0.95, 2, h),
      samples: errors.length,
    });
  }
  return { intervalMs, through: closed[end].time, steps };
}

export function calculateForecastFan(bars: Bar[], options: ForecastFanOptions): ForecastFanPoint[] {
  const { intervalMs, horizon = FORECAST_HORIZON, biases = {} } = options;
  const end = bars.length - 1;
  if (end < 4 || !valid(bars[end]) || !Number.isFinite(intervalMs) || intervalMs <= 0 ||
      !Number.isInteger(horizon) || horizon < 1 || horizon > 100) return [];
  const start = startOfRun(bars, end, intervalMs, WARMUP + 1);
  if (end - start < 4) return [];
  const scales = Array.from({ length: end - start }, (_, i) => oneBarScale(bars[start + i + 1], bars[start + i]));
  const sigma = volatility(scales, scales.length - 1);
  const last = bars[end];
  const calibration = options.calibration === undefined
    ? tuneForecastFromCandles(bars.slice(-HISTORY - 1, -1), horizon, intervalMs)
    : options.calibration;
  const steps = calibration?.intervalMs === intervalMs && calibration.through === bars[end - 1].time
    ? calibration.steps : undefined;

  // A short-lived book imbalance cannot compound for ten hourly candles.
  const flow = clip(biases.flowImb ?? 0);
  const book = 0.30 * clip(biases.obImb ?? 0) + 0.15 * clip(biases.btcObImb ?? 0);
  const pressure = book * 0.5 + (book * 0.5 + 0.30 * flow) * Math.sqrt(Math.max(0, clip(biases.toxicity ?? 0)));
  const micro = pressure * Math.min(1, Math.sqrt(60_000 / intervalMs));
  const scanner = clip(biases.scannerBias ?? 0);
  const result: ForecastFanPoint[] = [];
  let inner = 0;
  let outer = 0;
  for (let h = 1; h <= horizon; h++) {
    const step = steps?.[h - 1];
    const scale = sigma * Math.sqrt(h);
    // Model a one-off price adjustment, half of which fades over the next bars.
    // Without fresh directional evidence the current close remains the center.
    const impulse = micro * (0.5 + 0.5 * Math.exp(-(h - 1) / 3));
    const drift = sigma * (impulse + 0.15 * scanner * (1 - Math.exp(-h / 3)));
    inner = Math.max(inner, scale * (step?.inner ?? 1));
    outer = Math.max(outer, inner, scale * (step?.outer ?? 2));
    const price = (offset: number) => last.close * Math.exp(drift + offset);
    if (!(price(-outer) > 0 && Number.isFinite(price(outer)))) return [];
    result.push({
      time: last.time + intervalMs * h,
      median: price(0), upper1: price(inner), lower1: price(-inner),
      upper2: price(outer), lower2: price(-outer),
    });
  }
  return result;
}

// One fit per closed history. The store retains closed candle objects on
// intrabar ticks, but replaces them on REST corrections and backfills.
export function createForecastCalibrator() {
  let history: Bar[] = [];
  let interval = 0;
  let fit: ForecastCalibration | null = null;
  return (bars: Bar[], intervalMs: number) => {
    const count = Math.min(HISTORY, Math.max(0, bars.length - 1));
    const start = bars.length - count - 1;
    if (interval !== intervalMs || history.length !== count ||
        history.some((bar, i) => bar !== bars[start + i])) {
      interval = intervalMs;
      history = bars.slice(start, -1);
      fit = tuneForecastFromCandles(history, FORECAST_HORIZON, intervalMs);
    }
    return fit;
  };
}

export function displayForecast(fan: ForecastFanPoint[], reference?: number): ForecastFanPoint[] {
  if (reference === undefined) return fan;
  const reflect = (price: number) => 2 * reference - price;
  return fan.map(p => ({
    time: p.time, median: reflect(p.median),
    upper1: reflect(p.lower1), lower1: reflect(p.upper1),
    upper2: reflect(p.lower2), lower2: reflect(p.upper2),
  }));
}
