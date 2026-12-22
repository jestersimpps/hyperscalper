'use client';

import { useEffect, useState } from 'react';
import { createForecastScorer, type ForecastScore } from '@/lib/forecast-score';
import type { ForecastFanPoint } from '@/lib/forecast';

interface Props {
  candles: { time: number; close: number }[];
  intervalMs: number;
  tip?: ForecastFanPoint;
}

export default function ForecastResults({ candles, intervalMs, tip }: Props) {
  const [observe] = useState(() => createForecastScorer(intervalMs));
  const [score, setScore] = useState<ForecastScore>();

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const next = observe(candles, tip, Date.now());
      if (next) setScore(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [observe, candles, tip]);

  const details = score
    ? [
        `Mean absolute error in basis points over ${score.windows} overlapping forecasts`,
        `Forecast ${(score.errorBp / score.windows).toFixed(2)} · Flat price ${(score.flatErrorBp / score.windows).toFixed(2)}`,
        `Direction correct on ${score.hits} of ${score.calls} non-flat moves, including moves below the arrow threshold.`,
      ].join('\n')
    : 'Records the last forecast in the final 10 seconds of each candle. Results appear after the tenth following candle closes.';
  return (
    <span className="shrink-0 whitespace-nowrap text-primary-muted" title={details}>
      Forecast · {score ? `${score.windows} scored` : 'Collecting'}
    </span>
  );
}
