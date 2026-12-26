import MultiChartView from '@/components/multi-chart/MultiChartView';
import type { Metadata } from 'next';
import { symbolStaticParams } from '@/lib/static-params';
import { normalizeSymbol } from '@/lib/symbol-utils';

interface MultiChartPageProps {
  params: Promise<{
    address: string;
    symbol: string;
  }>;
}

export function generateStaticParams(): Array<{ address: string; symbol: string }> {
  return symbolStaticParams();
}

export async function generateMetadata({ params }: MultiChartPageProps): Promise<Metadata> {
  const { symbol } = await params;
  const coin = normalizeSymbol(symbol);

  return {
    title: `${coin} Multi-Chart | Hyperscalper`,
    description: `${coin} multi-timeframe analysis with synchronized charts`,
  };
}

export default async function MultiChartPage({ params }: MultiChartPageProps) {
  const { symbol } = await params;

  return <MultiChartView coin={normalizeSymbol(symbol)} />;
}
