import type { IStorageAdapter } from "./adapter"
import { BALANCE_STORAGE_KEY } from "./constants"

type StoredBalances = { [scopedToken: string]: string }

// Entries are keyed `${scope}:${token}` where scope = `${network}:${account}`
// (see balanceScope in useAsset). A cached balance can therefore never surface
// for a different network or account than the one that fetched it — the reset
// flow that clears stale contract state is user-confirmation-gated, so cold-
// start hydration cannot rely on it having run.
export class BalanceStorage {
  private static instance: BalanceStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): BalanceStorage {
    if (!BalanceStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      BalanceStorage.instance = new BalanceStorage(storage)
    }
    return BalanceStorage.instance
  }

  private async loadBalances(): Promise<StoredBalances> {
    const raw = await this.storage.getItem(BALANCE_STORAGE_KEY)
    if (raw === null) return {}

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.storage.removeItem(BALANCE_STORAGE_KEY)
      return {}
    }

    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      await this.storage.removeItem(BALANCE_STORAGE_KEY)
      return {}
    }

    for (const value of Object.values(parsed as Record<string, unknown>)) {
      if (typeof value !== "string") {
        await this.storage.removeItem(BALANCE_STORAGE_KEY)
        return {}
      }
      try {
        BigInt(value)
      } catch {
        await this.storage.removeItem(BALANCE_STORAGE_KEY)
        return {}
      }
    }

    return parsed as StoredBalances
  }

  private async saveBalances(balances: StoredBalances): Promise<void> {
    await this.storage.setItem(BALANCE_STORAGE_KEY, JSON.stringify(balances))
  }

  public async getBalance(scope: string, token: string): Promise<bigint | undefined> {
    const balances = await this.loadBalances()
    const value = balances[`${scope}:${token}`]
    return value === undefined ? undefined : BigInt(value)
  }

  public async updateBalance(scope: string, token: string, balance: bigint): Promise<void> {
    const balances = await this.loadBalances()
    balances[`${scope}:${token}`] = balance.toString()
    await this.saveBalances(balances)
  }

  public async removeBalance(scope: string, token: string): Promise<void> {
    const balances = await this.loadBalances()
    const key = `${scope}:${token}`
    if (!(key in balances)) return
    delete balances[key]
    await this.saveBalances(balances)
  }

  public async clear(): Promise<void> {
    await this.storage.removeItem(BALANCE_STORAGE_KEY)
  }
}
