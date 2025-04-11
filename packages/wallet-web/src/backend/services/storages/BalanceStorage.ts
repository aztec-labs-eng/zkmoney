import { Balance } from "src/types"

export const BALANCE_STORAGE_KEY = "obsidion_balances"

type SerializedBalance = { privateBalance: string; publicBalance: string }

export class BalanceStorage {
  private static loadAllAccounts(): { [address: string]: { [token: string]: SerializedBalance } } {
    const accounts = localStorage.getItem(BALANCE_STORAGE_KEY)
    return accounts ? JSON.parse(accounts) : {}
  }

  private static loadBalances(accountCompleteAddress: string) {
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

  private static saveBalances(accountCompleteAddress: string, balances: Map<string, Balance>) {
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

    localStorage.setItem(BALANCE_STORAGE_KEY, JSON.stringify(accounts))
  }

  public static updateBalance(accountCompleteAddress: string, token: string, balance: Balance) {
    const balances = this.loadBalances(accountCompleteAddress) ?? new Map<string, Balance>()
    balances.set(token, balance)
    this.saveBalances(accountCompleteAddress, balances)
  }

  public static removeBalance(accountCompleteAddress: string, token: string) {
    const balances = this.loadBalances(accountCompleteAddress)
    if (!balances) {
      throw new Error("No balances found")
    }
    balances.delete(token)
    this.saveBalances(accountCompleteAddress, balances)
  }

  // async and independent of other internal methods
  public static async removeAllBalances(accountCompleteAddress: string): Promise<void> {
    try {
      const accounts = localStorage.getItem(BALANCE_STORAGE_KEY)
      const allAccounts = accounts ? JSON.parse(accounts) : {}

      if (!allAccounts[accountCompleteAddress]) {
        console.log("No balances found for account", accountCompleteAddress.slice(0, 6) + "...")
        return
      }

      // Delete the account's balances
      delete allAccounts[accountCompleteAddress]

      // Save the updated accounts back to localStorage
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          localStorage.setItem(BALANCE_STORAGE_KEY, JSON.stringify(allAccounts))
          resolve()
        }, 0)
      })
    } catch (error) {
      throw error
    }
  }

  public static getBalance(accountCompleteAddress: string, token: string): Balance | undefined {
    const balances = this.loadBalances(accountCompleteAddress) ?? new Map<string, Balance>()
    return balances.get(token)
  }

  // Debug helper method
  public static dumpAllBalances(accountCompleteAddress: string): void {
    const balances = this.loadBalances(accountCompleteAddress) ?? new Map<string, Balance>()
    console.log("==== All Balances for Account ====")
    console.log(`Account: ${accountCompleteAddress.slice(0, 10)}...`)
    if (balances.size === 0) {
      console.log("No balances found")
    } else {
      balances.forEach((balance, token) => {
        console.log(`Token: ${token}`)
        console.log(`  Private: ${balance.privateBalance}`)
        console.log(`  Public: ${balance.publicBalance}`)
      })
    }
    console.log("================================")
  }
}
