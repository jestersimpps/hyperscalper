import type { OrderResponse } from '@nktkas/hyperliquid';
import type { Order, OrderType, OrderSide } from '@/models/Order';
import { useOrderStore } from '@/stores/useOrderStore';
import type { HyperliquidService } from './hyperliquid.service';

type Status = OrderResponse['response']['data']['statuses'][number];
type Placement = { oid: string } | { error: string };
const pending = new Map<string, Promise<Placement>>();
let sequence = 0;

// Keep the acknowledgement separate from the UI row. A poll may see
// the exchange order before its placement request has returned.
export function preview(coin: string, side: OrderSide, orderType: OrderType, price: number) {
  const tempId = `temp_${Date.now()}_${++sequence}`;
  let resolve!: (result: Placement) => void;
  pending.set(tempId, new Promise<Placement>(done => { resolve = done; }));
  const store = useOrderStore.getState();
  store.addOptimisticOrder(coin, {
    coin, side, price, orderType, tempId, oid: tempId, awaitingResponse: true,
    reduceOnly: orderType === 'stop' || orderType === 'tp',
  });

  function rollback(reason = 'Placement unconfirmed. Check open orders.') {
    if (!pending.delete(tempId)) return;
    if (useOrderStore.getState().service === store.service) store.rollbackOptimisticOrder(coin, tempId);
    resolve({ error: reason });
  }

  return {
    update: (patch: Partial<Order>) => {
      if (useOrderStore.getState().service === store.service) store.updateOptimisticOrder(coin, tempId, patch);
    },
    rollback,
    settle(status: Status | undefined) {
      if (status && 'resting' in status && status.resting.oid != null) {
        const oid = String(status.resting.oid);
        pending.delete(tempId);
        if (useOrderStore.getState().service === store.service) store.confirmOptimisticOrder(coin, tempId, oid);
        resolve({ oid });
        return 'resting';
      }
      if (status && 'filled' in status) {
        rollback('Order already filled');
        return 'filled';
      }
      const reason = status && 'error' in status ? status.error : 'Missing order acknowledgement';
      rollback(reason);
      throw new Error(reason);
    },
  };
}

export async function cancelSelected(
  service: HyperliquidService, coin: string, orders: Order[], single = false,
) {
  const store = useOrderStore.getState();
  const confirmed = orders.filter(o => !o.isOptimistic).map(o => o.oid);
  const waiting = orders.filter(o => o.isOptimistic).map(o => {
    if (o.tempId) store.updateOptimisticOrder(coin, o.tempId, { isPendingCancellation: true });
    const response = pending.get(o.tempId ?? '');
    if (!response && o.tempId) store.updateOptimisticOrder(coin, o.tempId, { isPendingCancellation: false });
    return response ?? Promise.resolve({ error: 'Missing placement acknowledgement' });
  });
  const metadata = service.getMetadataCache(coin);
  const attempted = new Set<string>();
  async function cancel(ids: string[]) {
    const targets = [...new Set(ids)].filter(id => !attempted.has(id));
    if (!targets.length) return;
    targets.forEach(id => {
      attempted.add(id);
      if (useOrderStore.getState().service === store.service) store.markPendingCancellation(coin, id);
    });
    try {
      const meta = await metadata;
      const result = single
        ? await service.cancelOrder(coin, Number(targets[0]), meta)
        : (await service.cancelOrdersByOid(meta, targets)).response;
      const failed = targets.filter((id, index) => {
        if (result.response.data.statuses[index] !== 'success') return true;
        if (useOrderStore.getState().service === store.service) store.confirmCancellation(coin, id);
        return false;
      });
      if (failed.length) throw new Error(`Cancellation unconfirmed for ${failed.join(', ')}`);
    } finally {
      if (useOrderStore.getState().service === store.service) {
        targets.forEach(id => store.clearPendingCancellation(coin, id));
      }
    }
  }

  // Cancel known IDs immediately. Each remaining leg follows as soon as
  // the exchange assigns its ID, even if a sibling leg fails.
  const results = await Promise.allSettled([
    metadata, cancel(confirmed),
    ...waiting.map(async acknowledgement => {
      const result = await acknowledgement;
      if ('error' in result) throw new Error(result.error);
      await cancel([result.oid]);
    }),
  ]);
  const failure = results.find(r => r.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}
