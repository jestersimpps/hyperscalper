// Hyperliquid quotes these coins per thousand and names them with a lowercase prefix, e.g. kPEPE.
const THOUSAND_SYMBOLS: ReadonlySet<string> = new Set(['KPEPE', 'KBONK', 'KSHIB', 'KFLOKI', 'KLUNC', 'KNEIRO']);

export function normalizeSymbol(symbol: string): string {
  const upper = symbol.toUpperCase();
  return /^k[A-Z]/.test(symbol) || THOUSAND_SYMBOLS.has(upper) ? `k${upper.slice(1)}` : upper;
}
