import { create } from 'zustand';
import { HyperliquidService } from '@/lib/services/hyperliquid.service';
import { MAX_PRICE_DECIMALS_PERP } from '@/lib/services/metadata-cache.service';

export interface SymbolMeta {
  name: string;
  szDecimals: number;
  maxLeverage: number;
}

interface SymbolMetaStore {
  metadata: Record<string, SymbolMeta>;
  loading: boolean;
  error: string | null;
  service: HyperliquidService | null;
  setService: (service: HyperliquidService) => void;
  fetchMetadata: () => Promise<void>;
  getDecimals: (symbol: string) => { price: number; size: number };
}

const DEFAULT_SIZE_DECIMALS = 4;

export const useSymbolMetaStore = create<SymbolMetaStore>((set, get) => ({
  metadata: {},
  loading: false,
  error: null,
  service: null,

  setService: (service: HyperliquidService) => {
    set({ service, metadata: {} });
  },

  fetchMetadata: async () => {
    const { service } = get();
    if (!service) {
      console.warn('Service not initialized yet, skipping metadata fetch');
      return;
    }

    set({ loading: true, error: null });

    try {
      const data = await service.getMeta();
      if (get().service !== service) return;

      if (!data.universe || !Array.isArray(data.universe)) {
        throw new Error('Invalid metadata response');
      }

      const metadata: Record<string, SymbolMeta> = {};
      data.universe.forEach((symbol: SymbolMeta) => {
        metadata[symbol.name] = symbol;
      });

      set({ metadata, loading: false });
    } catch (error) {
      if (get().service !== service) return;
      set({
        error: error instanceof Error ? error.message : 'Unknown error',
        loading: false
      });
    }
  },

  getDecimals: (symbol: string) => {
    const { metadata } = get();
    const sizeDecimals = metadata[symbol]?.szDecimals;

    return {
      price: MAX_PRICE_DECIMALS_PERP - (sizeDecimals ?? 0),
      size: sizeDecimals ?? DEFAULT_SIZE_DECIMALS,
    };
  },
}));
