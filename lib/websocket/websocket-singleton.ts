import type { ExchangeWebSocketService } from './exchange-websocket.interface';
import { HyperliquidWebSocketService } from './hyperliquid-websocket.service';

let testnet = false;

class WebSocketServiceManager {
  private static instance: ExchangeWebSocketService | null = null;
  private static activeSubscriptions = 0;
  private static disconnectTimeout: NodeJS.Timeout | null = null;

  static getService(type: 'hyperliquid' | 'binance' | 'bybit' = 'hyperliquid', isTestnet: boolean = testnet): ExchangeWebSocketService {
    if (isTestnet !== testnet) {
      this.reset();
      testnet = isTestnet;
    }
    if (this.disconnectTimeout) {
      clearTimeout(this.disconnectTimeout);
      this.disconnectTimeout = null;
    }

    if (!this.instance) {
      switch (type) {
        case 'hyperliquid':
          this.instance = new HyperliquidWebSocketService(isTestnet);
          break;
        case 'binance':
          throw new Error('Binance WebSocket service not yet implemented');
        case 'bybit':
          throw new Error('Bybit WebSocket service not yet implemented');
        default:
          throw new Error(`Unsupported exchange type: ${type}`);
      }
    }
    return this.instance;
  }

  static isCurrent(service: ExchangeWebSocketService) {
    return this.instance === service;
  }

  static incrementSubscriptions(): void {
    this.activeSubscriptions++;
    if (this.disconnectTimeout) {
      clearTimeout(this.disconnectTimeout);
      this.disconnectTimeout = null;
    }
  }

  static decrementSubscriptions(): void {
    this.activeSubscriptions--;

    if (this.activeSubscriptions <= 0) {
      this.activeSubscriptions = 0;

      if (this.disconnectTimeout) {
        clearTimeout(this.disconnectTimeout);
      }

      this.disconnectTimeout = setTimeout(() => {
        if (this.activeSubscriptions === 0 && this.instance) {
          this.instance.disconnect();
          this.instance = null;
        }
      }, 30000);
    }
  }

  static reset(): void {
    if (this.disconnectTimeout) {
      clearTimeout(this.disconnectTimeout);
      this.disconnectTimeout = null;
    }
    if (this.instance) {
      this.instance.disconnect();
      this.instance = null;
    }
    this.activeSubscriptions = 0;
  }
}

export function getWebSocketService(type: 'hyperliquid' | 'binance' | 'bybit' = 'hyperliquid', isTestnet: boolean = testnet): {
  service: ExchangeWebSocketService;
  trackSubscription: () => () => void;
} {
  const service = WebSocketServiceManager.getService(type, isTestnet);

  const trackSubscription = () => {
    WebSocketServiceManager.incrementSubscriptions();
    return () => {
      if (WebSocketServiceManager.isCurrent(service)) WebSocketServiceManager.decrementSubscriptions();
    };
  };

  return { service, trackSubscription };
}

export function resetWebSocketNetwork(isTestnet: boolean) {
  WebSocketServiceManager.reset();
  testnet = isTestnet;
}
