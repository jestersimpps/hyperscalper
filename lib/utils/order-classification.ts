import type { Order } from '@/models/Order';
import type { Position } from '@/models/Position';

export const isExitOrder = (order: Order): boolean =>
  order.reduceOnly ?? (order.orderType === 'stop' || order.orderType === 'tp');

export const isEntryOrder = (order: Order): boolean => !isExitOrder(order);

const closesPosition = (order: Order, position: Position) =>
  isExitOrder(order) && order.side === (position.side === 'long' ? 'sell' : 'buy');

export const isTpFor = (order: Order, position: Position): boolean =>
  order.orderType === 'tp' && closesPosition(order, position);

export const isSlFor = (order: Order, position: Position): boolean =>
  order.orderType === 'stop' && closesPosition(order, position);
