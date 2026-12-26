import type { CandleData } from '@/types';

const MARKET_SLIPPAGE_CAP = 0.005;
const STOP_SLIPPAGE_CAP = 0.10;

export function marketExecutionPrice(price: number, isBuy: boolean): number {
  return price * (isBuy ? 1 + MARKET_SLIPPAGE_CAP : 1 - MARKET_SLIPPAGE_CAP);
}

// Worst price a triggered stop may fill at. Hyperliquid fills at the book price,
// so a wide cap costs nothing extra but still fills when price gaps past the trigger.
export function stopExecutionPrice(triggerPrice: number, isBuy: boolean): number {
  return triggerPrice * (isBuy ? 1 + STOP_SLIPPAGE_CAP : 1 - STOP_SLIPPAGE_CAP);
}

export function calculateAverageCandleHeight(candles: CandleData[]): number {
  if (candles.length === 0) {
    return 0;
  }

  const last5Candles = candles.slice(-5);
  const heights = last5Candles.map(candle => candle.high - candle.low);
  const sum = heights.reduce((acc, height) => acc + height, 0);

  return sum / heights.length;
}
