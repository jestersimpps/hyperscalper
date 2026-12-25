import { describe, expect, it } from 'vitest';
import { normalizeSymbol } from '@/lib/symbol-utils';
import { formatCoinPrice } from '@/lib/format-utils';
import { useSymbolMetaStore as symbols } from '@/stores/useSymbolMetaStore';

describe('symbol names', () => {
  it.each([
    ['btc', 'BTC'], ['BTC', 'BTC'], ['kas', 'KAS'], ['KAITO', 'KAITO'],
    ['kPEPE', 'kPEPE'], ['kpepe', 'kPEPE'], ['KPEPE', 'kPEPE'], ['kNEWCOIN', 'kNEWCOIN'],
  ])('reads %s from a URL as %s', (input, expected) => {
    expect(normalizeSymbol(input)).toBe(expected);
  });
});

describe('price decimals', () => {
  it.each([
    ['STRK', 1, 0.06381, '0.06381'], ['HYPE', 2, 70.539, '70.539'],
    ['BTC', 5, 81394, '81394'], ['kPEPE', 0, 0.004157, '0.004157'],
  ])('shows every digit of the %s price', (name, szDecimals, price, expected) => {
    symbols.setState({ metadata: { [name]: { name, szDecimals, maxLeverage: 10 } } as any });
    expect(formatCoinPrice(name, price)).toBe(expected);
  });
});
