import type { HyperliquidService } from './hyperliquid.service';
import type { AccountBalance } from './types';

export class AccountBalanceCache {
  private static instance: AccountBalanceCache;
  private balances = new WeakMap<HyperliquidService, Map<string, {
    value: Promise<AccountBalance>;
    fetchedAt: number;
  }>>();
  private readonly TTL = 5000;

  private constructor() {}

  static getInstance(): AccountBalanceCache {
    if (!AccountBalanceCache.instance) {
      AccountBalanceCache.instance = new AccountBalanceCache();
    }
    return AccountBalanceCache.instance;
  }

  async getBalance(service: HyperliquidService, user?: string): Promise<AccountBalance> {
    let entries = this.balances.get(service);
    if (!entries) {
      entries = new Map();
      this.balances.set(service, entries);
    }
    const key = user?.toLowerCase() ?? '';
    const cached = entries.get(key);
    if (cached && Date.now() - cached.fetchedAt < this.TTL) return cached.value;

    const value = service.getAccountBalance(user);
    entries.set(key, { value, fetchedAt: Date.now() });
    try {
      return await value;
    } catch (error) {
      if (entries.get(key)?.value === value) entries.delete(key);
      throw error;
    }
  }

  invalidate(service?: HyperliquidService): void {
    if (service) this.balances.delete(service);
    else this.balances = new WeakMap();
  }
}

export const accountCache = AccountBalanceCache.getInstance();
