import SymbolView from '@/components/symbol/SymbolView';
import type { Metadata } from 'next';
import { symbolStaticParams } from '@/lib/static-params';
import { normalizeSymbol } from '@/lib/symbol-utils';

interface SymbolPageProps {
  params: Promise<{ address: string; symbol: string }>;
}

export function generateStaticParams(): Array<{ address: string; symbol: string }> {
  return symbolStaticParams();
}

export async function generateMetadata({ params }: SymbolPageProps): Promise<Metadata> {
  const { symbol } = await params;
  const coin = normalizeSymbol(symbol);

  return {
    title: `${coin} Trading | Hyperscalper`,
    description: `Real-time ${coin} chart with advanced scalping tools on Hyperliquid DEX`,
  };
}

export default async function SymbolPage({ params }: SymbolPageProps) {
  const { symbol } = await params;
  const coin = normalizeSymbol(symbol);

  return <SymbolView coin={coin} />;
}
