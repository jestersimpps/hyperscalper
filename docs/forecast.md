# Chart forecast

The dashed line projects the current close over ten candles. The inner and outer dotted lines target 68% and 95% coverage at each horizon. Coverage applies to the price at that horizon. The entire path can leave the ranges more often.

The scale blends absolute log returns with high-low ranges over two smoothing windows. At each horizon the model measures past absolute log moves relative to the volatility available at their start. It blends their empirical quantiles with fallback widths of one and two standard deviations. The fit uses at most 1,200 contiguous closed candles. A gap resets the available history. The last, potentially forming candle updates the anchor and current volatility only.

Fresh trade flow, order books and scanner signals can shift the center. The book and trade adjustment fades over the forecast and is smaller on longer intervals. Without these inputs, the center stays at the current close. The chart hides the arrow unless the final move exceeds 15% of the inner half-width.

Scanner signals must match the chart timeframe. Divergence freshness starts when the right-hand windows for both the price and RSI pivots have closed. A rescan cannot refresh an old pivot. Five-minute bars begin on five-minute boundaries, even as the one-minute buffer rolls.

## Check live direction

Turn on **Forecast** and leave the chart visible. Hover over **Forecast** in the chart legend to compare the mean absolute forecast error with the error from simply keeping the price unchanged. Lower is better. The tooltip also shows the number of correct directions among forecasts where both the predicted and realized price moved. This includes small shifts without arrows.

The chart keeps the last forecast observed in the final ten seconds of each candle. It scores that prediction against the close of the tenth following candle once a newer bar arrives. It skips gaps, invalid prices and windows without a timely observation. Both models use the same price at prediction time, including in inverted mode.

These rolling windows overlap, so consecutive results can reflect the same price move. The score stays in memory for the current chart and resets when the chart unmounts, the symbol or interval changes, or Forecast is disabled. There is no separate market feed, storage or upload for scoring.

## Candle replay

The replay evaluates the tenth candle using 1,200 preceding candles and moves forward ten candles at a time. It uses the second half of each file by default. The prior implementation tunes once at the start of each series, as it did when the chart mounted. The replays contain no live trade, order-book or scanner snapshots, so both models have the same flat center. These tests measure the ranges only.

| Markets | Version | Windows | Mean absolute error (bp) | Weighted interval score (bp) | Inner coverage | Outer coverage |
|---|---|---:|---:|---:|---:|---:|
| BTC, ETH, SOL | Previous | 2,880 | 74.492 | 42.535 | 67.85% | 90.24% |
| BTC, ETH, SOL | Current | 2,880 | 74.492 | 41.388 | 67.29% | 94.79% |
| XRP, DOGE, AVAX | Previous | 2,880 | 81.154 | 45.076 | 70.73% | 91.11% |
| XRP, DOGE, AVAX | Current | 2,880 | 81.154 | 44.392 | 68.02% | 94.83% |

Lower weighted interval scores mean a better balance between narrow ranges and missed outcomes. Both scores use log prices in basis points. The first group informed model selection. An experimental candle-based direction signal got 113 of 244 calls right in its second half and was removed. The second group was first evaluated after that decision. The markets and timeframes overlap in calendar time, so the windows are correlated. This replay does not establish live directional accuracy or trading returns.

## Repeat the comparison

Use Node 22.18 or newer. Place one public Hyperliquid candleSnapshot JSON array per symbol and interval in a directory. Each file should contain 4,800 consecutive closed candles in chronological order. Use the 1m, 5m, 15m and 1h intervals. The original runs used the last completed candles at 04:25 UTC and 04:31 UTC on 2026-12-22 for the first and second groups respectively. Results will vary with newer data.

```sh
git show 2f0a34d:lib/indicators.ts > /tmp/hyperscalper-prior.ts
node scripts/backtest-forecast.mjs /path/to/candles /tmp/hyperscalper-prior.ts
```

Omit the last argument to evaluate the current model alone. Set `FORECAST_DEV=1` to evaluate the first half after the initial 1,200 candles.
