// Node 22.18+. Input files contain public Hyperliquid candleSnapshot arrays.
// node scripts/backtest-forecast.mjs /path/to/candles [prior-indicators.ts]
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { calculateForecastFan, FORECAST_HORIZON as H } from '../lib/forecast.ts';

const [directory, priorFile] = process.argv.slice(2);
if (!directory) throw new Error('Pass a directory containing candleSnapshot JSON files');
const prior = priorFile && await import(pathToFileURL(resolve(priorFile)));
const development = process.env.FORECAST_DEV === '1';
const results = new Map();

function record(model, interval, anchor, actual, point) {
  const error = Math.abs(Math.log(actual / point.median)) * 1e4;
  let score = 0.5 * error;
  const coverage = [];
  for (const [lower, upper, alpha] of [[point.lower1, point.upper1, 0.32], [point.lower2, point.upper2, 0.05]]) {
    const outside = Math.max(0, Math.log(lower / actual), Math.log(actual / upper));
    coverage.push(Number(outside === 0));
    // Weighted interval score in log basis points. Penalizes both width and misses.
    score += (alpha / 2 * Math.log(upper / lower) + outside) * 1e4;
  }
  const call = point.median !== anchor && actual !== anchor;
  for (const key of [model + ' ' + interval, model + ' all']) {
    const row = results.get(key) ?? { n: 0, mae: 0, wis: 0, inner: 0, outer: 0, calls: 0, hits: 0 };
    row.n++;
    row.mae += error;
    row.wis += score / 2.5;
    row.inner += coverage[0];
    row.outer += coverage[1];
    if (call) {
      row.calls++;
      row.hits += Number((actual > anchor) === (point.median > anchor));
    }
    results.set(key, row);
  }
}

for (const file of readdirSync(directory).filter(f => f.endsWith('.json')).sort()) {
  const raw = JSON.parse(readFileSync(join(directory, file), 'utf8'));
  const bars = raw.map(c => ({ time: c.t, close: +c.c, high: +c.h, low: +c.l }));
  const intervalMs = raw[0].T + 1 - raw[0].t;
  if (bars.length < 2400 || bars.some((bar, i) => (i && bar.time - bars[i - 1].time !== intervalMs) ||
      !(bar.low > 0 && bar.high >= bar.close && bar.close >= bar.low) ||
      raw[i].s !== raw[0].s || raw[i].i !== raw[0].i || raw[i].T >= Date.now())) {
    throw new Error('Expected a single uninterrupted series of closed candles in ' + file);
  }
  const split = Math.floor(bars.length / 2);
  const from = development ? 1200 : split;
  const until = development ? split : bars.length;
  // Reproduce the previous chart's once-per-mount five-bar calibration,
  // ten-bar forecast and absence of any recorded live flow or book.
  const old = prior?.tuneForecastFromCandles(bars.slice(from - 1200, from), 5, 100);
  for (let i = from; i + H <= until; i += H) {
    const history = bars.slice(i - 1200, i);
    const anchor = history.at(-1).close;
    const target = bars[i + H - 1].close;
    const options = { horizon: H, intervalMs };
    record('Current', raw[0].i, anchor, target, calculateForecastFan(history, options).at(-1));
    if (prior) {
      const prev = prior.calculateForecastFan(history, { ...options, volMode: old?.volMode });
      record('Previous', raw[0].i, anchor, target, prev.at(-1));
    }
  }
}
const rows = {};
for (const [name, row] of results) {
  rows[name] = {
    windows: row.n,
    'MAE bp': +(row.mae / row.n).toFixed(3),
    'WIS bp': +(row.wis / row.n).toFixed(3),
    '68% band': +(100 * row.inner / row.n).toFixed(2),
    '95% band': +(100 * row.outer / row.n).toFixed(2),
    nonflat: row.calls,
    'hit %': row.calls ? +(100 * row.hits / row.calls).toFixed(2) : null,
  };
}
if (results.size === 0) throw new Error('No .json candle data found');
console.table(rows);
