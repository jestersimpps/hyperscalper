'use client';

import { ReactNode, useMemo, useCallback } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useShallow } from 'zustand/react/shallow';
import RightTradingPanel from '@/components/symbol/RightTradingPanel';
import OpenOrdersList from '@/components/orders/OpenOrdersList';
import Sidepanel from '@/components/layout/Sidepanel';
import WalletIndicator from '@/components/layout/WalletIndicator';
import WalletStats from '@/components/layout/WalletStats';
import StreamStatusIndicators from '@/components/layout/StreamStatusIndicators';
import MarketRegimeIndicator from '@/components/layout/MarketRegimeIndicator';
import { MobileTabBar } from '@/components/layout/MobileTabBar';
import CalendarIcon from '@/components/icons/CalendarIcon';
import EyeIcon from '@/components/icons/EyeIcon';
import SettingsIcon from '@/components/icons/SettingsIcon';
import { usePositionStore } from '@/stores/usePositionStore';
import { useOrderStore } from '@/stores/useOrderStore';
import { useSymbolMetaStore } from '@/stores/useSymbolMetaStore';
import { useSettingsStore } from '@/stores/useSettingsStore';
import { useCandleStore } from '@/stores/useCandleStore';
import { useTradingStore } from '@/stores/useTradingStore';
import { useAddressFromUrl } from '@/lib/hooks/use-address-from-url';
import { useIsDesktop } from '@/hooks/useIsDesktop';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { calculateAverageCandleHeight } from '@/lib/trading-utils';
import { playNotificationSound } from '@/lib/sound-utils';
import type { KeyBinding } from '@/lib/keyboard-utils';
import type { CandleData } from '@/types';

const EMPTY_CANDLES: CandleData[] = [];

interface AppShellProps {
  selectedSymbol: string;
  children: ReactNode;
}

export default function AppShell({ selectedSymbol, children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const coin = selectedSymbol || 'BTC';
  const address = useAddressFromUrl();
  const isTradesView = pathname?.includes('/trades');
  const isWatchlistView = pathname?.includes('/watchlist');

  const position = usePositionStore((state) => state.positions[coin]);
  const allPositions = usePositionStore((state) => state.positions);
  const confirmed = useOrderStore(state => state.orders[coin]);
  const optimistic = useOrderStore(state => state.optimisticOrders[coin]);
  const orders = useMemo(() => [...(confirmed ?? []), ...(optimistic ?? [])], [confirmed, optimistic]);
  const decimals = useSymbolMetaStore(useShallow((state) => state.getDecimals(coin)));
  const orderSettings = useSettingsStore((state) => state.settings.orders);
  const scannerEnabled = useSettingsStore((state) => state.settings.scanner.enabled);
  const invertedMode = useSettingsStore((state) => state.settings.chart.invertedMode);
  const chartInterval = useSettingsStore((state) => state.settings.chart.defaultInterval);
  const togglePanel = useSettingsStore((state) => state.togglePanel);
  const isPanelOpen = useSettingsStore((state) => state.isPanelOpen);
  const mobileActiveTab = useSettingsStore((state) => state.mobileActiveTab);
  const isDesktop = useIsDesktop();
  // Children bind global hotkeys and feed the candle store, so exactly one copy must be mounted.
  const showMobileChart = !isDesktop && mobileActiveTab === 'chart';

  const candleKey = `${coin}-${chartInterval}`;
  const candles = useCandleStore((state) => state.candles[candleKey] ?? EMPTY_CANDLES);
  const buyCloud = useTradingStore((state) => state.buyCloud);
  const sellCloud = useTradingStore((state) => state.sellCloud);
  const smLong = useTradingStore((state) => state.smLong);
  const smShort = useTradingStore((state) => state.smShort);
  const bigLong = useTradingStore((state) => state.bigLong);
  const bigShort = useTradingStore((state) => state.bigShort);
  const closePosition = useTradingStore((state) => state.closePosition);
  const closePositions = useTradingStore((state) => state.closePositions);
  const cancelEntryOrders = useTradingStore((state) => state.cancelEntryOrders);
  const cancelExitOrders = useTradingStore((state) => state.cancelExitOrders);
  const cancelTPOrders = useTradingStore((state) => state.cancelTPOrders);
  const cancelSLOrders = useTradingStore((state) => state.cancelSLOrders);
  const cancelAllOrders = useTradingStore((state) => state.cancelAllOrders);

  const handleBuyCloud = useCallback(async () => {
    const actualSide = invertedMode ? 'bearish' : 'bullish';
    playNotificationSound(actualSide, 'cloud');
    try {
      if (candles.length < 5) {
        return;
      }

      const priceInterval = calculateAverageCandleHeight(candles);
      const latestCandle = candles[candles.length - 1];
      const currentPrice = latestCandle.close;

      const tradeFn = invertedMode ? sellCloud : buyCloud;
      await tradeFn({
        symbol: coin,
        currentPrice,
        priceInterval,
        percentage: orderSettings.cloudPercentage
      });
    } catch {
      // Error executing buy cloud
    }
  }, [coin, candles, orderSettings.cloudPercentage, buyCloud, sellCloud, invertedMode]);

  const handleSellCloud = useCallback(async () => {
    const actualSide = invertedMode ? 'bullish' : 'bearish';
    playNotificationSound(actualSide, 'cloud');
    try {
      if (candles.length < 5) {
        return;
      }

      const priceInterval = calculateAverageCandleHeight(candles);
      const latestCandle = candles[candles.length - 1];
      const currentPrice = latestCandle.close;

      const tradeFn = invertedMode ? buyCloud : sellCloud;
      await tradeFn({
        symbol: coin,
        currentPrice,
        priceInterval,
        percentage: orderSettings.cloudPercentage
      });
    } catch {
      // Error executing sell cloud
    }
  }, [coin, candles, orderSettings.cloudPercentage, sellCloud, buyCloud, invertedMode]);

  const handleSmLong = useCallback(async () => {
    const actualSide = invertedMode ? 'bearish' : 'bullish';
    playNotificationSound(actualSide, 'standard');
    try {
      if (candles.length < 5) {
        return;
      }

      const priceInterval = calculateAverageCandleHeight(candles);
      const latestCandle = candles[candles.length - 1];
      const currentPrice = latestCandle.close;

      const tradeFn = invertedMode ? smShort : smLong;
      await tradeFn({
        symbol: coin,
        currentPrice,
        priceInterval,
        percentage: orderSettings.smallPercentage
      });
    } catch {
      // Error executing sm long
    }
  }, [coin, candles, orderSettings.smallPercentage, smLong, smShort, invertedMode]);

  const handleSmShort = useCallback(async () => {
    const actualSide = invertedMode ? 'bullish' : 'bearish';
    playNotificationSound(actualSide, 'standard');
    try {
      if (candles.length < 5) {
        return;
      }

      const priceInterval = calculateAverageCandleHeight(candles);
      const latestCandle = candles[candles.length - 1];
      const currentPrice = latestCandle.close;

      const tradeFn = invertedMode ? smLong : smShort;
      await tradeFn({
        symbol: coin,
        currentPrice,
        priceInterval,
        percentage: orderSettings.smallPercentage
      });
    } catch {
      // Error executing sm short
    }
  }, [coin, candles, orderSettings.smallPercentage, smShort, smLong, invertedMode]);

  const handleBigLong = useCallback(async () => {
    const actualSide = invertedMode ? 'bearish' : 'bullish';
    playNotificationSound(actualSide, 'big');
    try {
      if (candles.length < 5) {
        return;
      }

      const priceInterval = calculateAverageCandleHeight(candles);
      const latestCandle = candles[candles.length - 1];
      const currentPrice = latestCandle.close;

      const tradeFn = invertedMode ? bigShort : bigLong;
      await tradeFn({
        symbol: coin,
        currentPrice,
        priceInterval,
        percentage: orderSettings.bigPercentage
      });
    } catch {
      // Error executing big long
    }
  }, [coin, candles, orderSettings.bigPercentage, bigLong, bigShort, invertedMode]);

  const handleBigShort = useCallback(async () => {
    const actualSide = invertedMode ? 'bullish' : 'bearish';
    playNotificationSound(actualSide, 'big');
    try {
      if (candles.length < 5) {
        return;
      }

      const priceInterval = calculateAverageCandleHeight(candles);
      const latestCandle = candles[candles.length - 1];
      const currentPrice = latestCandle.close;

      const tradeFn = invertedMode ? bigLong : bigShort;
      await tradeFn({
        symbol: coin,
        currentPrice,
        priceInterval,
        percentage: orderSettings.bigPercentage
      });
    } catch {
      // Error executing big short
    }
  }, [coin, candles, orderSettings.bigPercentage, bigShort, bigLong, invertedMode]);

  const handleClose25 = useCallback(async () => {
    try {
      await closePosition({ symbol: coin, percentage: 25 });
    } catch (error) {
      alert(`Error closing position: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, closePosition]);

  const handleClose50 = useCallback(async () => {
    try {
      await closePosition({ symbol: coin, percentage: 50 });
    } catch (error) {
      alert(`Error closing position: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, closePosition]);

  const handleClose75 = useCallback(async () => {
    try {
      await closePosition({ symbol: coin, percentage: 75 });
    } catch (error) {
      alert(`Error closing position: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, closePosition]);

  const handleClose100 = useCallback(async () => {
    try {
      await closePosition({ symbol: coin, percentage: 100 });
    } catch (error) {
      alert(`Error closing position: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, closePosition]);

  const handleCloseAllPositions = useCallback(async () => {
    const symbols = Object.entries(allPositions)
      .filter(([, pos]) => pos && pos.size > 0)
      .map(([symbol]) => symbol);
    const failed = await closePositions(symbols);
    if (failed.length > 0) alert(`Close not confirmed, check these positions: ${failed.join(', ')}`);
  }, [allPositions, closePositions]);

  const keyBindings = useMemo<KeyBinding[]>(() => [
    { key: 'e', modifiers: { shift: true }, action: handleCloseAllPositions, description: 'Emergency Close All' },
  ], [handleCloseAllPositions]);
  useKeyboardShortcuts(keyBindings, !isPanelOpen);

  const handleCancelEntryOrders = useCallback(async () => {
    try {
      await cancelEntryOrders(coin);
    } catch (error) {
      alert(`Error canceling entry orders: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, cancelEntryOrders]);

  const handleCancelExitOrders = useCallback(async () => {
    try {
      await cancelExitOrders(coin);
    } catch (error) {
      alert(`Error canceling exit orders: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, cancelExitOrders]);

  const handleCancelTPOrders = useCallback(async () => {
    try {
      await cancelTPOrders(coin);
    } catch (error) {
      alert(`Error canceling TP orders: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, cancelTPOrders]);

  const handleCancelSLOrders = useCallback(async () => {
    try {
      await cancelSLOrders(coin);
    } catch (error) {
      alert(`Error canceling SL orders: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, cancelSLOrders]);

  const handleCancelAllOrders = useCallback(async () => {
    try {
      await cancelAllOrders(coin);
    } catch (error) {
      alert(`Error canceling all orders: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, [coin, cancelAllOrders]);

  return (
    <div className="flex flex-col h-screen bg-bg-primary text-primary font-mono">
      {/* Top Header with Title, Navigation Icons, and Wallet Indicator */}
      <header className="border-b-2 border-border-frame flex items-center justify-between px-2 md:px-4 py-1.5 w-full max-w-full overflow-hidden">
        {/* Left: Title */}
        <div className="text-primary text-sm font-bold tracking-wider terminal-text flex items-center gap-2 min-w-0 flex-shrink overflow-hidden">
          <span className="whitespace-nowrap overflow-hidden text-ellipsis">█ HYPERLIQUID TERMINAL <span className="text-primary-muted font-normal text-xs hidden sm:inline">v1.0.0</span></span>
          <span className="text-primary-muted font-normal text-xs hidden lg:inline">by</span>
          <a
            href="https://github.com/jestersimpps"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary-muted font-normal text-xs hover:text-primary hover:underline transition-colors hidden lg:inline"
          >
            @jestersimpps
          </a>
        </div>

        {/* Right: Navigation Icons + Wallet Indicator */}
        <div className="flex items-center gap-1 md:gap-3 flex-shrink-0">
          <StreamStatusIndicators />
          <MarketRegimeIndicator />
          <WalletStats />
          <button
            onClick={() => address && router.push(`/${address}/trades`)}
            className={`hidden md:flex px-2 py-1.5 active:scale-95 cursor-pointer transition-all rounded-sm ${
              isTradesView
                ? 'bg-primary/20 text-primary border-2 border-primary'
                : 'bg-bg-secondary text-primary-muted border-2 border-frame hover:text-primary hover:bg-primary/10'
            }`}
            title="Today's Trades"
          >
            <CalendarIcon />
          </button>
          <button
            onClick={() => address && router.push(`/${address}/watchlist`)}
            className={`hidden md:flex px-2 py-1.5 active:scale-95 cursor-pointer transition-all rounded-sm ${
              isWatchlistView
                ? 'bg-primary/20 text-primary border-2 border-primary'
                : 'bg-bg-secondary text-primary-muted border-2 border-frame hover:text-primary hover:bg-primary/10'
            }`}
            title="Wallet Watchlist"
          >
            <EyeIcon />
          </button>
          <button
            onClick={togglePanel}
            className="px-2 py-1.5 bg-bg-secondary text-primary-muted border-2 border-frame hover:text-primary hover:bg-primary/10 active:scale-95 cursor-pointer transition-all rounded-sm"
            title="Settings"
          >
            <SettingsIcon />
          </button>
          <WalletIndicator />
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex flex-1 overflow-hidden">
        {/* Desktop Layout - 3 columns (≥768px) */}
        <div className="hidden md:flex flex-1 overflow-hidden">
          {/* Left Sidepanel */}
          <aside className={`${scannerEnabled ? 'w-[500px]' : 'w-[270px]'} border-r-2 border-border-frame overflow-y-auto transition-all duration-300`}>
            <Sidepanel selectedSymbol={selectedSymbol} />
          </aside>

          {/* Center Content */}
          <main className="flex-1 h-full overflow-hidden">
            {!showMobileChart && children}
          </main>

          {/* Right Trading Panel */}
          <RightTradingPanel
            coin={coin}
            position={position}
            orders={orders}
            decimals={decimals}
            onBuyCloud={handleBuyCloud}
            onSellCloud={handleSellCloud}
            onSmLong={handleSmLong}
            onSmShort={handleSmShort}
            onBigLong={handleBigLong}
            onBigShort={handleBigShort}
            onClose25={handleClose25}
            onClose50={handleClose50}
            onClose75={handleClose75}
            onClose100={handleClose100}
            onCloseAllPositions={handleCloseAllPositions}
            onCancelEntryOrders={handleCancelEntryOrders}
            onCancelExitOrders={handleCancelExitOrders}
            onCancelTPOrders={handleCancelTPOrders}
            onCancelSLOrders={handleCancelSLOrders}
            onCancelAllOrders={handleCancelAllOrders}
          />

          {/* Orders List Column */}
          <OpenOrdersList currentSymbol={coin} />
        </div>

        {/* Mobile Layout - Single tab view (<768px) */}
        <div className="flex md:hidden flex-1 overflow-x-hidden overflow-y-hidden w-full h-full">
          {mobileActiveTab === 'scanner' && (
            <div className="flex-1 h-full overflow-y-auto overflow-x-hidden w-full pb-14">
              <Sidepanel selectedSymbol={selectedSymbol} mobileView="scanner" />
            </div>
          )}

          {mobileActiveTab === 'symbols' && (
            <div className="flex-1 h-full overflow-y-auto overflow-x-hidden w-full pb-14">
              <Sidepanel selectedSymbol={selectedSymbol} mobileView="symbols" />
            </div>
          )}

          {showMobileChart && (
            <main className="flex-1 h-full overflow-hidden w-full pb-14">
              {children}
            </main>
          )}

          {mobileActiveTab === 'actions' && (
            <div className="flex-1 h-full overflow-y-auto overflow-x-hidden w-full pb-14">
              <RightTradingPanel
                coin={coin}
                position={position}
                orders={orders}
                decimals={decimals}
                onBuyCloud={handleBuyCloud}
                onSellCloud={handleSellCloud}
                onSmLong={handleSmLong}
                onSmShort={handleSmShort}
                onBigLong={handleBigLong}
                onBigShort={handleBigShort}
                onClose25={handleClose25}
                onClose50={handleClose50}
                onClose75={handleClose75}
                onClose100={handleClose100}
                onCloseAllPositions={handleCloseAllPositions}
                onCancelEntryOrders={handleCancelEntryOrders}
                onCancelExitOrders={handleCancelExitOrders}
                onCancelTPOrders={handleCancelTPOrders}
                onCancelSLOrders={handleCancelSLOrders}
                onCancelAllOrders={handleCancelAllOrders}
              />
            </div>
          )}

          {mobileActiveTab === 'orders-positions' && (
            <div className="flex-1 h-full overflow-y-auto overflow-x-hidden w-full pb-14">
              <OpenOrdersList currentSymbol={coin} />
            </div>
          )}
        </div>
      </div>

      {/* Mobile Tab Bar */}
      <MobileTabBar />
    </div>
  );
}
