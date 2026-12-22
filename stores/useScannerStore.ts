import { create } from 'zustand';
import type { ScanResult, ScannerStatus } from '@/models/Scanner';
import type { HyperliquidService } from '@/lib/services/hyperliquid.service';
import { ScannerService } from '@/lib/services/scanner.service';
import { useSettingsStore } from './useSettingsStore';
import { useTopSymbolsStore } from './useTopSymbolsStore';
import { playNotificationSound } from '@/lib/sound-utils';
import { flashTitle, requestNotificationPermission, showScanNotification } from '@/lib/notifications';
import { yieldToMain } from '@/lib/performance-utils';

interface ScannerStore {
  results: ScanResult[];
  status: ScannerStatus;
  intervalId: NodeJS.Timeout | null;
  previousSymbols: Set<string>;
  service: HyperliquidService | null;
  scannerService: ScannerService | null;
  setService: (service: HyperliquidService) => void;
  runScan: () => Promise<void>;
  startAutoScan: () => void;
  startAutoScanWithDelay: () => void;
  stopAutoScan: () => void;
  clearResults: () => void;
}

export const useScannerStore = create<ScannerStore>((set, get) => ({
  results: [],
  status: {
    isRunning: false,
    isScanning: false,
    lastScanTime: null,
    error: null,
  },
  intervalId: null,
  previousSymbols: new Set(),
  service: null,
  scannerService: null,

  setService: (service: HyperliquidService) => {
    set({
      service,
      scannerService: new ScannerService(service)
    });
  },

  runScan: async () => {
    const { status, scannerService } = get();
    if (status.isScanning) return;

    if (!scannerService) {
      console.warn('Scanner service not initialized');
      return;
    }

    set({
      status: {
        ...status,
        isScanning: true,
        error: null,
      },
    });

    try {
      const settings = useSettingsStore.getState().settings.scanner;
      const indicatorSettings = useSettingsStore.getState().settings.indicators;

      const topSymbolsStore = useTopSymbolsStore.getState();
      const symbols = topSymbolsStore.symbols
        .slice(0, settings.topMarkets)
        .map(s => s.name);

      if (symbols.length === 0) {
        set({
          status: {
            ...get().status,
            isScanning: false,
            lastScanTime: Date.now(),
            error: 'No symbols available to scan',
          },
        });
        return;
      }

      const newResults: ScanResult[] = [];

      if (settings.stochasticScanner.enabled) {
        const stochResults = await scannerService.scanMultipleSymbols(symbols, {
          timeframes: settings.stochasticScanner.timeframes,
          config: settings.stochasticScanner,
          variants: indicatorSettings.stochastic.variants,
        });
        newResults.push(...stochResults);
        await yieldToMain();
      }

      if (settings.volumeSpikeScanner.enabled) {
        const volumeResults = await scannerService.scanMultipleSymbolsForVolume(symbols, {
          timeframes: settings.volumeSpikeScanner.timeframes,
          config: settings.volumeSpikeScanner,
        });
        newResults.push(...volumeResults);
        await yieldToMain();
      }

      if (settings.emaAlignmentScanner.enabled) {
        const emaResults = await scannerService.scanMultipleSymbolsForEmaAlignment(symbols, {
          timeframes: settings.emaAlignmentScanner.timeframes,
          config: settings.emaAlignmentScanner,
        });
        newResults.push(...emaResults);
        await yieldToMain();
      }

      if (settings.macdReversalScanner.enabled) {
        const macdResults = await scannerService.scanMultipleSymbolsForMacdReversal(symbols, {
          timeframes: settings.macdReversalScanner.timeframes,
          config: settings.macdReversalScanner,
        });
        newResults.push(...macdResults);
        await yieldToMain();
      }

      if (settings.rsiReversalScanner.enabled) {
        const rsiResults = await scannerService.scanMultipleSymbolsForRsiReversal(symbols, {
          timeframes: settings.rsiReversalScanner.timeframes,
          config: settings.rsiReversalScanner,
        });
        newResults.push(...rsiResults);
        await yieldToMain();
      }

      if (settings.channelScanner.enabled) {
        const channelResults = await scannerService.scanMultipleSymbolsForChannel(symbols, {
          timeframes: settings.channelScanner.timeframes,
          config: settings.channelScanner,
        });
        newResults.push(...channelResults);
        await yieldToMain();
      }

      if (settings.divergenceScanner.enabled) {
        const divergenceResults = await scannerService.scanMultipleSymbolsForDivergence(symbols, {
          timeframes: settings.divergenceScanner.timeframes,
          config: settings.divergenceScanner,
        });
        newResults.push(...divergenceResults);
        await yieldToMain();
      }

      if (settings.supportResistanceScanner?.enabled) {
        const supportResistanceResults = await scannerService.scanMultipleSymbolsForSupportResistance(symbols, {
          timeframes: settings.supportResistanceScanner.timeframes,
          config: settings.supportResistanceScanner,
        });
        newResults.push(...supportResistanceResults);
        await yieldToMain();
      }

      if (settings.ascendingTriangleScanner?.enabled) {
        const triangleResults = await scannerService.scanMultipleSymbolsForAscendingTriangle(symbols, {
          timeframes: settings.ascendingTriangleScanner.timeframes,
          config: settings.ascendingTriangleScanner,
        });
        newResults.push(...triangleResults);
        await yieldToMain();
      }

      if (settings.cupAndHandleScanner?.enabled) {
        const cupResults = await scannerService.scanMultipleSymbolsForCupAndHandle(symbols, {
          timeframes: settings.cupAndHandleScanner.timeframes,
          config: settings.cupAndHandleScanner,
        });
        newResults.push(...cupResults);
      }

      if (get().scannerService !== scannerService) return;
      const newSymbols = new Set(newResults.map((r: ScanResult) => r.symbol));

      if (newResults.length > 0) {
        const firstResult = newResults[0];

        if (settings.playSound) {
          playNotificationSound(firstResult.signalType).catch(err =>
            console.error('Error playing sound:', err)
          );
        }

        showScanNotification(newResults);

        if (typeof document !== 'undefined' && document.hidden) {
          const label = newResults.length === 1
            ? `🔔 ${firstResult.symbol}`
            : `🔔 ${newResults.length} signals`;
          flashTitle(label);
        }
      }

      set({
        results: newResults,
        previousSymbols: newSymbols,
        status: {
          ...get().status,
          isScanning: false,
          lastScanTime: Date.now(),
          error: null,
        },
      });
    } catch (error) {
      if (get().scannerService !== scannerService) return;
      console.error('Scanner error:', error);
      set({
        status: {
          ...get().status,
          isScanning: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        },
      });
    }
  },

  startAutoScan: () => {
    const { status, intervalId } = get();

    if (status.isRunning || intervalId) return;

    requestNotificationPermission();

    get().runScan();

    const settings = useSettingsStore.getState().settings.scanner;
    const intervalMs = settings.scanInterval * 60 * 1000;

    const newIntervalId = setInterval(() => {
      get().runScan();
    }, intervalMs);

    set({
      intervalId: newIntervalId,
      status: {
        ...status,
        isRunning: true,
      },
    });
  },

  startAutoScanWithDelay: () => {
    const { status, intervalId } = get();

    if (status.isRunning || intervalId) return;

    requestNotificationPermission();

    const settings = useSettingsStore.getState().settings.scanner;
    const intervalMs = settings.scanInterval * 60 * 1000;

    const newIntervalId = setInterval(() => {
      get().runScan();
    }, intervalMs);

    set({
      intervalId: newIntervalId,
      status: {
        ...status,
        isRunning: true,
      },
    });
  },

  stopAutoScan: () => {
    const { intervalId, status } = get();

    if (intervalId) {
      clearInterval(intervalId);
    }

    set({
      intervalId: null,
      status: {
        ...status,
        isRunning: false,
      },
    });
  },

  clearResults: () => {
    set({ results: [], previousSymbols: new Set() });
  },
}));
