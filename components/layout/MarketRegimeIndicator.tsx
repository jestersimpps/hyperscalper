'use client';

import { memo } from 'react';
import { useMarketRegimeStore, type RegimeState } from '@/stores/useMarketRegimeStore';

const LABELS: Record<RegimeState, string> = {
  ACCUMULATION: 'ACCUM',
  LOW_VOL_TREND: 'TREND',
  HIGH_VOL_CHOP: 'CHOP',
  CRASH: 'CRASH',
};

const COLORS: Record<RegimeState, string> = {
  ACCUMULATION: 'text-primary-muted',
  LOW_VOL_TREND: 'text-bullish',
  HIGH_VOL_CHOP: 'text-amber-400',
  CRASH: 'text-bearish',
};

function MarketRegimeIndicator() {
  const current = useMarketRegimeStore(s => s.current);
  const probabilities = useMarketRegimeStore(s => s.probabilities);
  const lastUpdate = useMarketRegimeStore(s => s.lastUpdate);

  if (!lastUpdate) {
    return (
      <div className="hidden lg:flex items-center gap-1 px-2 py-1 text-[10px] font-mono border-r-2 border-frame mr-1">
        <span className="text-primary-muted">REGIME</span>
        <span className="text-primary-muted">—</span>
      </div>
    );
  }

  const confidence = Math.round((probabilities[current] ?? 0) * 100);

  return (
    <div
      className="hidden lg:flex items-center gap-1 px-2 py-1 text-[10px] font-mono border-r-2 border-frame mr-1"
      title={Object.entries(probabilities)
        .map(([k, v]) => `${LABELS[k as RegimeState]} ${Math.round(v * 100)}%`)
        .join('  ')}
    >
      <span className="text-primary-muted">REGIME</span>
      <span className={`${COLORS[current]} font-bold`}>{LABELS[current]}</span>
      <span className="text-primary-muted">{confidence}%</span>
    </div>
  );
}

export default memo(MarketRegimeIndicator);
