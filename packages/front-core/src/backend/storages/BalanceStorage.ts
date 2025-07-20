import { Balance } from "src/types"
import { StorageAdapter } from "./interfaces"
import { BALANCE_STORAGE_KEY } from "./constants"

type SerializedBalance = { privateBalance: string; publicBalance: string }

export class BalanceStorage {
  private static instance: BalanceStorage | null = null
  private adapter: StorageAdapter

  private constructor(adapter: StorageAdapter) {
    this.adapter = adapter
  }

  public static getInstance(adapter: StorageAdapter): BalanceStorage {
    if (!BalanceStorage.instance) {
      BalanceStorage.instance = new BalanceStorage(adapter)
    }
    return BalanceStorage.instance
  }

  private loadAllAccounts(): { [address: string]: { [token: string]: SerializedBalance } } {
    const accounts = this.adapter.getItem(BALANCE_STORAGE_KEY)
    return accounts ? JSON.parse(accounts) : {}
  }

  private loadBalances(accountCompleteAddress: string) {
    const accounts = this.loadAllAccounts()
    const balances = accounts[accountCompleteAddress]

    if (balances) {
      return new Map<string, Balance>(
        Object.entries(balances).map(([token, serializedBalance]) => [
          token,
          {
            privateBalance: Number(serializedBalance.privateBalance),
            publicBalance: Number(serializedBalance.publicBalance),
          },
        ]),
      )
    }
  }

  private saveBalances(accountCompleteAddress: string, balances: Map<string, Balance>) {
    const accounts = this.loadAllAccounts()

    accounts[accountCompleteAddress] = Object.fromEntries(
      Array.from(balances.entries()).map(([token, balance]) => [
        token,
        {
          privateBalance: balance.privateBalance.toString(),
          publicBalance: balance.publicBalance.toString(),
        },
      ]),
    )

    this.adapter.setItem(BALANCE_STORAGE_KEY, JSON.stringify(accounts))
  }

  public updateBalance(accountCompleteAddress: string, token: string, balance: Balance) {
    const balances = this.loadBalances(accountCompleteAddress) ?? new Map<string, Balance>()
    balances.set(token, balance)
    this.saveBalances(accountCompleteAddress, balances)
  }

  public removeBalance(accountCompleteAddress: string, token: string) {
    const balances = this.loadBalances(accountCompleteAddress)
    if (!balances) {
      throw new Error("No balances found")
    }
    balances.delete(token)
    this.saveBalances(accountCompleteAddress, balances)
  }

  // async and independent of other internal methods
  public async removeAllBalances(accountCompleteAddress: string): Promise<void> {
    try {
      const accounts = this.adapter.getItem(BALANCE_STORAGE_KEY)
      const allAccounts = accounts ? JSON.parse(accounts) : {}

      if (!allAccounts[accountCompleteAddress]) {
        console.log("No balances found for account", accountCompleteAddress.slice(0, 6) + "...")
        return
      }

      // Delete the account's balances
      delete allAccounts[accountCompleteAddress]

      // Save the updated accounts back to storage
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          this.adapter.setItem(BALANCE_STORAGE_KEY, JSON.stringify(allAccounts))
          resolve()
        }, 0)
      })
    } catch (error) {
      throw error
    }
  }

  public getBalance(accountCompleteAddress: string, token: string): Balance | undefined {
    const balances = this.loadBalances(accountCompleteAddress) ?? new Map<string, Balance>()
    return balances.get(token)
  }

  public clear() {
    this.adapter.removeItem(BALANCE_STORAGE_KEY)
  }
}
