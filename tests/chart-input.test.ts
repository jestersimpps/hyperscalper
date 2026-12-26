import { describe, expect, it } from 'vitest';
import { invertCandles, isLatestCandleUpdate } from '@/lib/candle-utils';
import { mirrorPrice } from '@/lib/inverted-utils';
import { matchesKey } from '@/lib/keyboard-utils';

const bar = (time: number, close = 100) => ({ time, open: close, high: close + 1, low: close - 1, close });
const key = (init: Partial<KeyboardEvent>) => ({
  key: 'A', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...init,
}) as KeyboardEvent;

describe('matchesKey', () => {
  it('requires exactly the bound modifiers', () => {
    expect(matchesKey(key({}), 'a')).toBe(true);
    expect(matchesKey(key({ shiftKey: true }), 'a')).toBe(false);
    expect(matchesKey(key({ shiftKey: true }), 'a', { shift: true })).toBe(true);
    for (const extra of ['ctrlKey', 'altKey', 'metaKey']) {
      expect(matchesKey(key({ shiftKey: true, [extra]: true }), 'a', { shift: true })).toBe(false);
    }
  });
});

describe('mirrorPrice', () => {
  it('turns a price read off the inverted chart back into the market price', () => {
    const candles = [bar(1, 100), bar(2, 95)];
    expect(mirrorPrice(invertCandles(candles, true)[1].close, 100)).toBe(95);
    expect(mirrorPrice(95, undefined)).toBe(95);
  });
});

describe('isLatestCandleUpdate', () => {
  const drawn = [bar(1), bar(2), bar(3)];

  it('accepts ticks and appended candles, including at the history cap', () => {
    expect(isLatestCandleUpdate(drawn, [...drawn.slice(0, 2), bar(3, 101)])).toBe(true);
    expect(isLatestCandleUpdate(drawn, [...drawn, bar(4)])).toBe(true);
    expect(isLatestCandleUpdate(drawn, [...drawn.slice(1), bar(4)])).toBe(true);
  });

  it('requires a redraw when older candles are added or corrected', () => {
    expect(isLatestCandleUpdate([], drawn)).toBe(false);
    expect(isLatestCandleUpdate(drawn, [bar(0), ...drawn])).toBe(false);
    expect(isLatestCandleUpdate(drawn, [...drawn, bar(4), bar(5)])).toBe(false);
    expect(isLatestCandleUpdate(drawn, [...drawn.slice(0, 2), bar(3, 90), bar(4)])).toBe(false);
    expect(isLatestCandleUpdate([bar(1), drawn[2]], drawn)).toBe(false);
  });
});
