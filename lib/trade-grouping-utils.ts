import type { UserFill } from '@/types';

export interface PositionGroup {
  id: string;
  coin: string;
  side: 'long' | 'short';
  fills: UserFill[];
  entryTime: number;
  exitTime: number;
  averageEntry: number;
  totalQuantity: number;
  totalPnl: number;
  totalFees: number;
}

const signedSize = (fill: UserFill): number => (fill.side === 'buy' ? fill.size : -fill.size);

// A fill that flips a position closes one trade and opens the next.
const splitReversal = (fill: UserFill): UserFill[] => {
  const endPosition = fill.startPosition + signedSize(fill);
  if (fill.startPosition * endPosition >= 0) return [fill];

  const closedSize = Math.abs(fill.startPosition);
  const closingFee = (fill.fee * closedSize) / fill.size;
  return [
    { ...fill, size: closedSize, fee: closingFee },
    { ...fill, size: Math.abs(endPosition), fee: fill.fee - closingFee, startPosition: 0, closedPnl: 0 },
  ];
};

export const groupFillsByPosition = (fills: UserFill[]): PositionGroup[] => {
  if (fills.length === 0) return [];

  const sortedFills = [...fills].sort((a, b) => a.time - b.time);
  const groups: PositionGroup[] = [];
  const fillsBySymbol: Record<string, UserFill[]> = {};

  sortedFills.forEach(fill => {
    if (!fillsBySymbol[fill.coin]) {
      fillsBySymbol[fill.coin] = [];
    }
    fillsBySymbol[fill.coin].push(fill);
  });

  Object.entries(fillsBySymbol).forEach(([coin, coinFills]) => {
    let currentFills: UserFill[] = [];

    coinFills.flatMap(splitReversal).forEach((fill) => {
      currentFills.push(fill);

      if (fill.startPosition + signedSize(fill) === 0) {
        groups.push(createPositionGroup(coin, currentFills));
        currentFills = [];
      }
    });

    if (currentFills.length > 0) {
      const group = createPositionGroup(coin, currentFills);
      groups.push(group);
    }
  });

  return groups.sort((a, b) => b.exitTime - a.exitTime);
};

const createPositionGroup = (coin: string, fills: UserFill[]): PositionGroup => {
  if (fills.length === 0) {
    throw new Error('Cannot create position group from empty fills array');
  }

  const firstFill = fills[0];
  const lastFill = fills[fills.length - 1];

  // Positions opened before the first fill already have a size, and may only be closed here.
  const carriedPosition = firstFill.startPosition;
  const side = (carriedPosition || signedSize(firstFill)) > 0 ? 'long' : 'short';

  let totalWeightedPrice = 0;
  let entryQuantity = 0;
  let carriedEntryPrice: number | null = null;
  let totalPnl = 0;
  let totalFees = 0;

  fills.forEach(fill => {
    const isEntry = (side === 'long' && fill.side === 'buy') ||
                    (side === 'short' && fill.side === 'sell');

    if (isEntry) {
      totalWeightedPrice += fill.price * fill.size;
      entryQuantity += fill.size;
    } else if (carriedPosition !== 0 && carriedEntryPrice === null) {
      const pnlPerUnit = fill.closedPnl / fill.size;
      carriedEntryPrice = side === 'long' ? fill.price - pnlPerUnit : fill.price + pnlPerUnit;
    }

    totalPnl += fill.closedPnl;
    totalFees += fill.fee;
  });

  const averageEntry = carriedEntryPrice ?? (entryQuantity > 0 ? totalWeightedPrice / entryQuantity : firstFill.price);

  return {
    id: `${coin}-${side}-${firstFill.time}-${lastFill.time}`,
    coin,
    side,
    fills,
    entryTime: firstFill.time,
    exitTime: lastFill.time,
    averageEntry,
    totalQuantity: Math.abs(carriedPosition) + entryQuantity,
    totalPnl,
    totalFees
  };
};
