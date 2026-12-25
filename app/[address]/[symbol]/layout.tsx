'use client';

import { use, ReactNode, useEffect } from 'react';
import { normalizeSymbol } from '@/lib/symbol-utils';

interface SymbolLayoutProps {
  children: ReactNode;
  params: Promise<{ address: string; symbol: string }>;
}

export default function SymbolLayout({ children, params }: SymbolLayoutProps) {
  const { symbol } = use(params);
  const coin = normalizeSymbol(symbol);

  useEffect(() => {
    document.title = `${coin} - HyperScalper`;
  }, [coin]);

  return (
    <>
      <style jsx global>{`
        body {
          background: var(--background-primary);
          font-family: 'Courier New', monospace;
        }
        .terminal-border {
          border: 1px solid var(--border-frame);
        }
        .terminal-text {
        }
      `}</style>

      {children}
    </>
  );
}
