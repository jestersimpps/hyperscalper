import { describe, expect, it, vi } from 'vitest';
import { HyperliquidService } from '@/lib/services/hyperliquid.service';

const PAGE = 2000;
const wire = (time: number, tid: number) => ({
  coin: 'BTC', px: '100', sz: '1', side: 'B', time, startPosition: '0', closedPnl: '0', fee: '0',
  oid: tid, tid, hash: '0x', crossed: true, feeToken: 'USDC',
});

function serve(times: number[]) {
  const all = times.map((time, i) => wire(time, i));
  const service = new HyperliquidService(null, '0xabc', true);
  const userFillsByTime = vi.fn(async ({ startTime, endTime }: { startTime: number; endTime?: number }) =>
    all.filter(f => f.time >= startTime && f.time <= (endTime ?? Infinity)).slice(0, PAGE));
  (service as any).publicClient = { userFillsByTime, userFills: vi.fn(async () => [...all].reverse().slice(0, PAGE)) };
  return { service, userFillsByTime, ids: all.map(f => f.tid) };
}

describe('user fills', () => {
  it('loads every page once when a page ends inside a millisecond', async () => {
    const { service, userFillsByTime, ids } = serve(Array.from({ length: 4500 }, (_, i) => 1000 + Math.floor(i / 3)));
    expect((await service.getUserFillsByTime(1000, 9000)).map(f => f.tid)).toEqual(ids);
    expect(userFillsByTime).toHaveBeenCalledTimes(3);
  });

  it('stops when one millisecond fills a whole page', async () => {
    const { service } = serve([...Array(PAGE).fill(1000), 1001]);
    expect(await service.getUserFillsByTime(1000, 9000)).toHaveLength(PAGE + 1);
  });

  it('passes request failures on', async () => {
    const { service, userFillsByTime } = serve([]);
    userFillsByTime.mockRejectedValueOnce(new Error('offline'));
    await expect(service.getUserFillsByTime(1000)).rejects.toThrow('offline');
  });

  it('returns the latest fills oldest first', async () => {
    const { service, ids } = serve(Array.from({ length: 2500 }, () => 1000));
    expect((await service.getLatestUserFills()).map(f => f.tid)).toEqual(ids.slice(500));
  });
});
