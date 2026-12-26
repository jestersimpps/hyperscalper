import type {
  ExchangeWebSocketService,
  CandleSubscriptionParams,
  TradeSubscriptionParams,
  OrderbookSubscriptionParams,
  CandleCallback,
  TradeCallback,
  AllMidsCallback,
  OrderbookCallback,
  CandleData,
  TradeData,
  AllMidsData,
  OrderbookData,
  OrderbookLevel
} from './exchange-websocket.interface';

import { EventClient, WebSocketTransport } from '@nktkas/hyperliquid';
import type { Candle, WsTrade } from '@nktkas/hyperliquid';

interface BookLevelRaw {
  px: string;
  sz: string;
  n?: number;
}
interface BookSnapshot {
  coin: string;
  time: number;
  levels: [BookLevelRaw[], BookLevelRaw[]];
}
import { useSymbolMetaStore } from '@/stores/useSymbolMetaStore';
import { useWebSocketStatusStore } from '@/stores/useWebSocketStatusStore';
import { formatPrice, formatSize } from '@/lib/format-utils';

type StreamHandle = Promise<{ unsubscribe: () => Promise<void> }>;

interface Subscription {
  start: (client: EventClient) => StreamHandle;
  handle: StreamHandle | null;
}

const MAX_BOOK_LEVELS = 25;

export class HyperliquidWebSocketService implements ExchangeWebSocketService {
  private wsTransport: WebSocketTransport | null = null;
  private eventClient: EventClient | null = null;
  private subscriptions: Map<string, Subscription> = new Map();
  private isInitialized = false;
  private sequence = 0;
  private pending = new Set<string>();
  private wsUrl: string;

  constructor(isTestnet: boolean = false) {
    this.wsUrl = isTestnet
      ? 'wss://api.hyperliquid-testnet.xyz/ws'
      : 'wss://api.hyperliquid.xyz/ws';
  }

  private async initialize(): Promise<void> {
    if (this.isInitialized) return;

    try {
      useWebSocketStatusStore.getState().setOverallStatus('connecting');
      this.wsTransport = new WebSocketTransport({
        url: this.wsUrl,
        keepAlive: { interval: 20_000 },
        reconnect: {
          maxRetries: Number.POSITIVE_INFINITY,
          connectionTimeout: 10_000,
          connectionDelay: (attempt) => Math.min(150 * (1 << Math.min(attempt, 6)), 10_000),
        },
      });
      this.eventClient = new EventClient({ transport: this.wsTransport });
      this.isInitialized = true;
      useWebSocketStatusStore.getState().setOverallStatus('connected');

      const socket = this.wsTransport.socket;
      socket.addEventListener('open', () => {
        if (this.wsTransport?.socket !== socket) return;
        for (const [id, subscription] of this.subscriptions) {
          if (!subscription.handle) this.connect(id, subscription);
        }
        useWebSocketStatusStore.getState().setOverallStatus('connected');
      });
      socket.addEventListener('close', () => {
        if (this.wsTransport?.socket !== socket) return;
        // The SDK drops every stream when the socket closes and never restores them.
        for (const subscription of this.subscriptions.values()) subscription.handle = null;
        useWebSocketStatusStore.getState().setOverallStatus('connecting');
      });
      socket.addEventListener('error', () => {
        if (this.wsTransport?.socket !== socket) return;
        useWebSocketStatusStore.getState().setOverallStatus('error');
      });
    } catch (error) {
      useWebSocketStatusStore.getState().setOverallStatus('error');
      throw error;
    }
  }

  private open(subscriptionId: string, start: Subscription['start']): string {
    this.pending.add(subscriptionId);
    this.initialize().then(() => {
      if (!this.pending.delete(subscriptionId)) return;
      const subscription: Subscription = { start, handle: null };
      this.subscriptions.set(subscriptionId, subscription);
      this.connect(subscriptionId, subscription);
    }).catch(() => { this.pending.delete(subscriptionId); });
    return subscriptionId;
  }

  private connect(subscriptionId: string, subscription: Subscription): void {
    if (!this.eventClient) return;
    const handle = subscription.start(this.eventClient);
    subscription.handle = handle;
    void handle.catch(() => {
      if (subscription.handle !== handle) return;
      subscription.handle = null;
      if (this.subscriptions.has(subscriptionId)) useWebSocketStatusStore.getState().setOverallStatus('error');
    });
  }

  subscribeToCandles(params: CandleSubscriptionParams, callback: CandleCallback): string {
    const subscriptionId = `candle_${params.coin}_${params.interval}_${++this.sequence}`;

    return this.open(subscriptionId, (client) => {
      return client.candle(
        { coin: params.coin, interval: params.interval },
        (candle: Candle) => {
          if (!this.subscriptions.has(subscriptionId)) return;
          try {
            const open = parseFloat(candle.o);
            const high = parseFloat(candle.h);
            const low = parseFloat(candle.l);
            const close = parseFloat(candle.c);
            const volume = parseFloat(candle.v || '0');

            const decimals = useSymbolMetaStore.getState().getDecimals(params.coin);

            const candleData: CandleData = {
              time: candle.t,
              open,
              high,
              low,
              close,
              volume,
              openFormatted: formatPrice(open, decimals.price),
              highFormatted: formatPrice(high, decimals.price),
              lowFormatted: formatPrice(low, decimals.price),
              closeFormatted: formatPrice(close, decimals.price),
              volumeFormatted: formatSize(volume, decimals.size)
            };
            callback(candleData);
          } catch {
            // Error processing candle
          }
        }
      );
    });
  }

  subscribeToTrades(params: TradeSubscriptionParams, callback: TradeCallback): string {
    const subscriptionId = `trade_${params.coin}_${++this.sequence}`;

    return this.open(subscriptionId, (client) => {
      return client.trades(
        { coin: params.coin },
        (trades: WsTrade[]) => {
          if (!this.subscriptions.has(subscriptionId)) return;
          try {
            const decimals = useSymbolMetaStore.getState().getDecimals(params.coin);
            const tradeBatch = trades.map((trade: WsTrade): TradeData => {
              const price = parseFloat(trade.px);
              const size = parseFloat(trade.sz);
              return {
                time: trade.time,
                price,
                size,
                side: trade.side === 'B' ? 'buy' : 'sell',
                priceFormatted: formatPrice(price, decimals.price),
                sizeFormatted: formatSize(size, decimals.size)
              };
            });
            callback(tradeBatch);
          } catch {
            // Error processing trade
          }
        }
      );
    });
  }

  subscribeToAllMids(callback: AllMidsCallback): string {
    const subscriptionId = `allmids_${++this.sequence}`;

    return this.open(subscriptionId, (client) => {
      return client.allMids(
        (data: { mids: { [coin: string]: string } }) => {
          if (!this.subscriptions.has(subscriptionId)) return;
          try {
            const prices: AllMidsData = {};
            Object.entries(data.mids).forEach(([coin, price]) => {
              prices[coin] = parseFloat(price);
            });
            callback(prices);
          } catch {
            // Error processing allMids
          }
        }
      );
    });
  }

  subscribeToOrderbook(params: OrderbookSubscriptionParams, callback: OrderbookCallback): string {
    const subscriptionId = `orderbook_${params.coin}_${++this.sequence}`;

    return this.open(subscriptionId, (client) => {
      const l2Args: { coin: string; nSigFigs?: 2 | 3 | 4 | 5 | null; mantissa?: 2 | 5 | null } = {
        coin: params.coin,
      };
      if (params.nSigFigs !== undefined) l2Args.nSigFigs = params.nSigFigs;
      if (params.mantissa !== undefined) l2Args.mantissa = params.mantissa;

      return client.l2Book(
        l2Args,
        (book: BookSnapshot) => {
          if (!this.subscriptions.has(subscriptionId)) return;
          try {
            const rawBids = book.levels?.[0] ?? [];
            const rawAsks = book.levels?.[1] ?? [];

            let bidTotal = 0;
            const bids: OrderbookLevel[] = [];
            for (let i = 0; i < rawBids.length && i < MAX_BOOK_LEVELS; i++) {
              const price = parseFloat(rawBids[i].px);
              const size = parseFloat(rawBids[i].sz);
              if (!Number.isFinite(price) || !Number.isFinite(size)) continue;
              bidTotal += size;
              bids.push({ price, size, total: bidTotal });
            }

            let askTotal = 0;
            const asks: OrderbookLevel[] = [];
            for (let i = 0; i < rawAsks.length && i < MAX_BOOK_LEVELS; i++) {
              const price = parseFloat(rawAsks[i].px);
              const size = parseFloat(rawAsks[i].sz);
              if (!Number.isFinite(price) || !Number.isFinite(size)) continue;
              askTotal += size;
              asks.push({ price, size, total: askTotal });
            }

            const data: OrderbookData = {
              coin: book.coin ?? params.coin,
              time: book.time ?? Date.now(),
              bids,
              asks,
            };
            callback(data);
          } catch {
            // Error processing orderbook
          }
        }
      );
    });
  }

  unsubscribe(subscriptionId: string): void {
    this.pending.delete(subscriptionId);
    const handle = this.subscriptions.get(subscriptionId)?.handle;
    this.subscriptions.delete(subscriptionId);
    void handle?.then(stream => stream.unsubscribe()).catch(() => {});
  }

  disconnect(): void {
    this.pending.clear();
    for (const id of this.subscriptions.keys()) this.unsubscribe(id);

    if (this.wsTransport) {
      try {
        this.wsTransport.close().catch(() => {});
      } catch {
        // Ignore cleanup errors
      }
      this.wsTransport = null;
    }

    this.eventClient = null;
    this.isInitialized = false;
    useWebSocketStatusStore.getState().setOverallStatus('disconnected');
  }

  isConnected(): boolean {
    return this.isInitialized && this.wsTransport !== null;
  }
}
