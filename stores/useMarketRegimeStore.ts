import { create } from 'zustand';
import type { PerpsMeta } from '@nktkas/hyperliquid';
import type { AssetCtx } from '@/lib/services/types';

export type RegimeState =
  | 'ACCUMULATION'
  | 'LOW_VOL_TREND'
  | 'HIGH_VOL_CHOP'
  | 'CRASH';

export const REGIME_STATES: readonly RegimeState[] = [
  'ACCUMULATION',
  'LOW_VOL_TREND',
  'HIGH_VOL_CHOP',
  'CRASH',
] as const;

export interface RegimeFeatures {
  logReturn: number;
  volZ: number;
  direction: number;
  breadth: number;
}

interface FeatureHistoryEntry {
  meanLogReturn: number;
  realizedVol: number;
}

const HISTORY_CAPACITY = 60;
const VOL_LOOKBACK = 20;
const TOP_N = 20;

const PRIOR_UNIFORM: Record<RegimeState, number> = {
  ACCUMULATION: 0.25,
  LOW_VOL_TREND: 0.25,
  HIGH_VOL_CHOP: 0.25,
  CRASH: 0.25,
};

const TRANSITION: Record<RegimeState, Record<RegimeState, number>> = {
  ACCUMULATION: {
    ACCUMULATION: 0.85,
    LOW_VOL_TREND: 0.10,
    HIGH_VOL_CHOP: 0.04,
    CRASH: 0.01,
  },
  LOW_VOL_TREND: {
    LOW_VOL_TREND: 0.85,
    ACCUMULATION: 0.05,
    HIGH_VOL_CHOP: 0.08,
    CRASH: 0.02,
  },
  HIGH_VOL_CHOP: {
    HIGH_VOL_CHOP: 0.80,
    LOW_VOL_TREND: 0.08,
    ACCUMULATION: 0.05,
    CRASH: 0.07,
  },
  CRASH: {
    CRASH: 0.75,
    HIGH_VOL_CHOP: 0.15,
    ACCUMULATION: 0.08,
    LOW_VOL_TREND: 0.02,
  },
};

interface EmissionProfile {
  meanReturn: number;
  stdReturn: number;
  meanVol: number;
  stdVol: number;
}

const EMISSIONS: Record<RegimeState, EmissionProfile> = {
  ACCUMULATION:  { meanReturn:  0.000, stdReturn: 0.008, meanVol: -0.7, stdVol: 0.6 },
  LOW_VOL_TREND: { meanReturn:  0.015, stdReturn: 0.012, meanVol: -0.2, stdVol: 0.6 },
  HIGH_VOL_CHOP: { meanReturn:  0.000, stdReturn: 0.025, meanVol:  0.8, stdVol: 0.7 },
  CRASH:         { meanReturn: -0.030, stdReturn: 0.020, meanVol:  1.5, stdVol: 0.8 },
};

function gaussian(x: number, mean: number, std: number): number {
  const z = (x - mean) / std;
  return Math.exp(-0.5 * z * z) / std;
}

function emissionLikelihood(
  state: RegimeState,
  logReturn: number,
  volZ: number,
): number {
  const p = EMISSIONS[state];
  const ret = gaussian(logReturn, p.meanReturn, p.stdReturn);
  const vol = gaussian(volZ, p.meanVol, p.stdVol);
  return ret * vol;
}

interface MarketRegimeStore {
  current: RegimeState;
  probabilities: Record<RegimeState, number>;
  features: RegimeFeatures | null;
  history: FeatureHistoryEntry[];
  lastUpdate: number | null;

  updateFromGlobalPoll: (data: { meta: PerpsMeta; assetCtxs: AssetCtx[] }) => void;
  reset: () => void;
}

export const useMarketRegimeStore = create<MarketRegimeStore>((set, get) => ({
  current: 'ACCUMULATION',
  probabilities: { ...PRIOR_UNIFORM },
  features: null,
  history: [],
  lastUpdate: null,

  reset: () => {
    set({
      current: 'ACCUMULATION',
      probabilities: { ...PRIOR_UNIFORM },
      features: null,
      history: [],
      lastUpdate: null,
    });
  },

  updateFromGlobalPoll: (data) => {
    const { meta, assetCtxs } = data;

    const rows = meta.universe
      .map((u, i) => {
        const ctx = assetCtxs[i];
        if (!ctx || u.isDelisted) return null;
        const mark = parseFloat(ctx.markPx);
        const prev = parseFloat(ctx.prevDayPx);
        const vlm = parseFloat(ctx.dayNtlVlm || '0');
        if (!(mark > 0 && prev > 0 && Number.isFinite(mark / prev))) return null;
        return { mark, prev, vlm };
      })
      .filter((r): r is { mark: number; prev: number; vlm: number } => r !== null)
      .sort((a, b) => b.vlm - a.vlm)
      .slice(0, TOP_N);

    if (rows.length < 5) return;

    const logReturns = rows.map(r => Math.log(r.mark / r.prev));
    const meanLogReturn = logReturns.reduce((s, x) => s + x, 0) / logReturns.length;

    const sqDev = logReturns.reduce((s, x) => s + (x - meanLogReturn) ** 2, 0);
    const realizedVol = Math.sqrt(sqDev / logReturns.length);

    const breadth = logReturns.filter(x => x > 0).length / logReturns.length;
    const direction = Math.sign(meanLogReturn);

    const prevHistory = get().history;
    const nextHistory = [...prevHistory, { meanLogReturn, realizedVol }].slice(-HISTORY_CAPACITY);

    const volWindow = nextHistory.slice(-VOL_LOOKBACK).map(h => h.realizedVol);
    let volZ = 0;
    if (volWindow.length >= 5) {
      // Center before summing so identical observations have exactly zero variance.
      const origin = volWindow[0];
      const mu = origin + volWindow.reduce((s, x) => s + (x - origin), 0) / volWindow.length;
      const sigma = Math.sqrt(
        volWindow.reduce((s, x) => s + (x - mu) ** 2, 0) / volWindow.length,
      );
      volZ = sigma > 1e-12 ? (realizedVol - mu) / sigma : 0;
    }

    const prior = get().probabilities;
    const unnormalized: Record<RegimeState, number> = {
      ACCUMULATION: 0,
      LOW_VOL_TREND: 0,
      HIGH_VOL_CHOP: 0,
      CRASH: 0,
    };

    for (const next of REGIME_STATES) {
      let predicted = 0;
      for (const prev of REGIME_STATES) {
        predicted += prior[prev] * TRANSITION[prev][next];
      }
      unnormalized[next] = predicted * emissionLikelihood(next, meanLogReturn, volZ);
    }

    const total = REGIME_STATES.reduce((s, k) => s + unnormalized[k], 0);
    const posterior: Record<RegimeState, number> = total > 0
      ? {
          ACCUMULATION: unnormalized.ACCUMULATION / total,
          LOW_VOL_TREND: unnormalized.LOW_VOL_TREND / total,
          HIGH_VOL_CHOP: unnormalized.HIGH_VOL_CHOP / total,
          CRASH: unnormalized.CRASH / total,
        }
      : { ...PRIOR_UNIFORM };

    let argmax: RegimeState = 'ACCUMULATION';
    let max = -Infinity;
    for (const s of REGIME_STATES) {
      if (posterior[s] > max) {
        max = posterior[s];
        argmax = s;
      }
    }

    set({
      current: argmax,
      probabilities: posterior,
      features: { logReturn: meanLogReturn, volZ, direction, breadth },
      history: nextHistory,
      lastUpdate: Date.now(),
    });
  },
}));
