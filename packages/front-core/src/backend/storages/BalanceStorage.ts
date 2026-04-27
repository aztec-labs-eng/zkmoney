import { IStorageAdapter } from "@obsidion/sdk"
import { BALANCE_STORAGE_KEY } from "./constants"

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

  private async loadAllAccounts(): Promise<{
    [address: string]: { [token: string]: string }
  }> {
    const accounts = await this.storage.getItem(BALANCE_STORAGE_KEY)
    return accounts ? JSON.parse(accounts) : {}
  }

  private async loadBalances(
    accountCompleteAddress: string,
  ): Promise<Map<string, bigint> | undefined> {
    const accounts = await this.loadAllAccounts()
    const balances = accounts[accountCompleteAddress]

    if (balances) {
      return new Map<string, bigint>(
        Object.entries(balances).map(([token, serializedBalance]) => [
          token,
          BigInt(serializedBalance),
        ]),
      )
    }
  }

  private async saveBalances(accountCompleteAddress: string, balances: Map<string, bigint>) {
    const accounts = await this.loadAllAccounts()

    accounts[accountCompleteAddress] = Object.fromEntries(
      Array.from(balances.entries()).map(([token, balance]) => [token, balance.toString()]),
    )

    await this.storage.setItem(BALANCE_STORAGE_KEY, JSON.stringify(accounts))
  }

  public async updateBalance(accountCompleteAddress: string, token: string, balance: bigint) {
    const balances =
      (await this.loadBalances(accountCompleteAddress)) ?? new Map<string, bigint>()

    balances.set(token, balance)

    await this.saveBalances(accountCompleteAddress, balances)
  }

  public async removeBalance(accountCompleteAddress: string, token: string) {
    const balances = await this.loadBalances(accountCompleteAddress)
    if (!balances) {
      throw new Error("No balances found")
    }
    balances.delete(token)
    await this.saveBalances(accountCompleteAddress, balances)
  }

  // async and independent of other internal methods
  public async removeAllBalances(accountCompleteAddress: string): Promise<void> {
    try {
      const accounts = await this.storage.getItem(BALANCE_STORAGE_KEY)
      const allAccounts = accounts ? JSON.parse(accounts) : {}

      if (!allAccounts[accountCompleteAddress]) {
        console.log("No balances found for account", accountCompleteAddress.slice(0, 6) + "...")
        return
      }

      // Delete the account's balances
      delete allAccounts[accountCompleteAddress]

      // Save the updated accounts back to storage
      await new Promise<void>((resolve) => {
        setTimeout(async () => {
          await this.storage.setItem(BALANCE_STORAGE_KEY, JSON.stringify(allAccounts))
          resolve()
        }, 0)
      })
    } catch (error) {
      throw error
    }
  }

  public async getBalance(
    accountCompleteAddress: string,
    token: string,
  ): Promise<bigint | undefined> {
    const balances =
      (await this.loadBalances(accountCompleteAddress)) ?? new Map<string, bigint>()
    return balances.get(token)
  }

  public async clear() {
    await this.storage.removeItem(BALANCE_STORAGE_KEY)
  }
}
