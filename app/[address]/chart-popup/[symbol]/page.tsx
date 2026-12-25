import ChartPopupView from '@/components/chart-popup/ChartPopupView';
import type { Metadata } from 'next';
import { symbolStaticParams } from '@/lib/static-params';
import { normalizeSymbol } from '@/lib/symbol-utils';

interface ChartPopupPageProps {
  params: Promise<{
    address: string;
    symbol: string;
  }>;
}

export function generateStaticParams(): Array<{ address: string; symbol: string }> {
  return symbolStaticParams();
}

export async function generateMetadata({ params }: ChartPopupPageProps): Promise<Metadata> {
  const { symbol } = await params;
  const coin = normalizeSymbol(symbol);

  return {
    title: `${coin} Chart | Hyperscalper`,
    description: `${coin} chart popup window for multi-monitor trading setup`,
  };
}

export default async function ChartPopupPage({ params }: ChartPopupPageProps) {
  const { address, symbol } = await params;

  return <ChartPopupView coin={normalizeSymbol(symbol)} address={address} />;
}
