'use client';

import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import MultiTimeframeChart from '@/components/MultiTimeframeChart';
import { useSymbolMetaStore } from '@/stores/useSymbolMetaStore';
import { useCandleStore } from '@/stores/useCandleStore';
import { getCandleTimeWindow } from '@/lib/time-utils';
import { formatPrice } from '@/lib/format-utils';
import type { TimeInterval } from '@/types';

interface MultiChartViewProps {
  coin: string;
}

export default function MultiChartView({ coin }: MultiChartViewProps) {
  const service = useCandleStore(state => state.service);
  const decimals = useSymbolMetaStore(useShallow((state) => state.getDecimals(coin)));

  const fetchCandles = useCandleStore((state) => state.fetchCandles);
  const subscribeToCandles = useCandleStore((state) => state.subscribeToCandles);
  const unsubscribeFromCandles = useCandleStore((state) => state.unsubscribeFromCandles);
  const candles1m = useCandleStore((state) => state.candles[`${coin}-1m`]) ?? [];

  useEffect(() => {
    if (!service) return;
    const intervals: TimeInterval[] = ['1m', '5m', '15m', '1h'];

    intervals.forEach((interval) => {
      const { startTime, endTime } = getCandleTimeWindow(interval);
      fetchCandles(coin, interval, startTime, endTime);
      subscribeToCandles(coin, interval);
    });

    return () => {
      intervals.forEach((interval) => {
        unsubscribeFromCandles(coin, interval);
      });
    };
  }, [service, coin, fetchCandles, subscribeToCandles, unsubscribeFromCandles]);

  const currentPrice = candles1m.length > 0 ? candles1m[candles1m.length - 1].close : 0;

  return (
    <div className="min-h-screen w-screen bg-bg-primary overflow-hidden">
      <div className="flex flex-col h-screen">
        <div className="terminal-border p-2 flex-none m-2">
          <div className="text-center">
            <span className="text-primary text-lg font-bold tracking-wider">
              {coin}/USD {currentPrice > 0 && `- $${formatPrice(currentPrice, decimals.price)}`}
            </span>
            <span className="text-primary-muted text-xs ml-4 uppercase tracking-wider">
              Multi-Timeframe View
            </span>
          </div>
        </div>
        <div className="flex-1 min-h-0">
          <MultiTimeframeChart coin={coin} />
        </div>
      </div>
    </div>
  );
}
