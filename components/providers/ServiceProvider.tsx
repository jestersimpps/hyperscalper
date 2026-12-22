'use client';

import { useEffect } from 'react';
import { useHyperliquidService } from '@/lib/hooks/use-hyperliquid-service';
import { useAddressFromUrl } from '@/lib/hooks/use-address-from-url';
import { usePositionStore } from '@/stores/usePositionStore';
import { useSymbolMetaStore } from '@/stores/useSymbolMetaStore';
import { useOrderStore } from '@/stores/useOrderStore';
import { useCandleStore } from '@/stores/useCandleStore';
import { useTradingStore } from '@/stores/useTradingStore';
import { useTopSymbolsStore } from '@/stores/useTopSymbolsStore';
import { useUserFillsStore } from '@/stores/useUserFillsStore';
import { useScannerStore } from '@/stores/useScannerStore';
import { useSymbolVolatilityStore } from '@/stores/useSymbolVolatilityStore';
import { useGlobalPollingStore } from '@/stores/useGlobalPollingStore';
import { useSymbolCandlesStore } from '@/stores/useSymbolCandlesStore';
import { useTradesStore } from '@/stores/useTradesStore';
import { useOrderbookStore } from '@/stores/useOrderbookStore';
import { useSidebarPricesStore } from '@/stores/useSidebarPricesStore';
import { useMarketRegimeStore } from '@/stores/useMarketRegimeStore';
import { useWebSocketStatusStore } from '@/stores/useWebSocketStatusStore';
import { resetWebSocketNetwork } from '@/lib/websocket/websocket-singleton';

function resetSession() {
  useGlobalPollingStore.getState().stopGlobalPolling();
  useScannerStore.getState().stopAutoScan();
  resetWebSocketNetwork(false);
  // Discard account snapshots, prices and subscription handles together.
  useGlobalPollingStore.setState(useGlobalPollingStore.getInitialState());
  useTradingStore.setState(useTradingStore.getInitialState());
  usePositionStore.setState(usePositionStore.getInitialState());
  useOrderStore.setState(useOrderStore.getInitialState());
  useUserFillsStore.setState(useUserFillsStore.getInitialState());
  useCandleStore.setState(useCandleStore.getInitialState());
  useTopSymbolsStore.setState(useTopSymbolsStore.getInitialState());
  useScannerStore.setState(useScannerStore.getInitialState());
  useSymbolMetaStore.setState(useSymbolMetaStore.getInitialState());
  useSymbolVolatilityStore.setState(useSymbolVolatilityStore.getInitialState());
  useSymbolCandlesStore.setState(useSymbolCandlesStore.getInitialState());
  useTradesStore.setState(useTradesStore.getInitialState());
  useOrderbookStore.setState(useOrderbookStore.getInitialState());
  useSidebarPricesStore.setState(useSidebarPricesStore.getInitialState());
  useWebSocketStatusStore.setState(useWebSocketStatusStore.getInitialState());
  useMarketRegimeStore.getState().reset();
}

export function ServiceProvider({ children, minimal = false }: { children: React.ReactNode; minimal?: boolean }) {
  const address = useAddressFromUrl();
  const service = useHyperliquidService(address || undefined);
  const installed = useCandleStore(state => state.service);

  useEffect(() => {
    if (!service) return;
    resetWebSocketNetwork(service.isTestnet);
    useSymbolMetaStore.getState().setService(service);
    useCandleStore.getState().setService(service);
    void useSymbolMetaStore.getState().fetchMetadata();
    if (!minimal) {
      usePositionStore.getState().setService(service);
      useOrderStore.getState().setService(service);
      useTradingStore.getState().setService(service);
      useTopSymbolsStore.getState().setService(service);
      useUserFillsStore.getState().setService(service);
      useScannerStore.getState().setService(service);
      useSymbolVolatilityStore.getState().setService(service);
      useSymbolCandlesStore.getState().setService(service);
      useGlobalPollingStore.getState().setService(service);
    }
    return resetSession;
  }, [service, minimal]);

  // Mount subscribers only after the correct network is installed.
  return installed === service ? <>{children}</> : null;
}
