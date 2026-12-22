import { Order, OrderType, OrderSide } from '@/models/Order';
import type { FrontendOrder } from '@nktkas/hyperliquid';

export function mapHyperliquidOrder(order: FrontendOrder): Order {
  const side = order.side?.toUpperCase() === 'A' ? 'sell' : 'buy';
  const size = Math.abs(parseFloat(order.origSz || order.sz || '0'));

  let orderType: OrderType = 'limit';
  let price = 0;

  if (order.isTrigger && order.triggerPx) {
    price = parseFloat(order.triggerPx);

    if (order.reduceOnly || order.isPositionTpsl) {
      const label = order.orderType?.toLowerCase() ?? '';
      // Position triggers may use a generic Market label. The trigger
      // direction distinguishes a stop from a target after breakeven.
      const condition = order.triggerCondition?.toLowerCase() ?? '';
      const stopDirection = side === 'sell' ? /below|</ : /above|>/;
      if (label.includes('stop')) orderType = 'stop';
      else if (label.includes('take profit') || label.includes('takeprofit')) orderType = 'tp';
      else if (stopDirection.test(condition)) orderType = 'stop';
      else if (/above|below|[<>]/.test(condition) || order.isPositionTpsl) orderType = 'tp';
      else orderType = 'trigger';
    } else {
      orderType = 'trigger';
    }
  } else {
    price = parseFloat(order.limitPx || '0');
    orderType = 'limit';
  }

  return {
    oid: order.oid.toString(),
    coin: order.coin,
    side: side as OrderSide,
    price,
    size,
    orderType,
    reduceOnly: order.reduceOnly || order.isPositionTpsl,
    timestamp: order.timestamp || Date.now(),
  };
}

export function mapHyperliquidOrders(orders: FrontendOrder[]): Order[] {
  return orders.map(mapHyperliquidOrder);
}
