import { Balance, Visibility } from "src/backend"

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

  public static updateBalance(
    accountCompleteAddress: string,
    token: string,
    balance: Balance,
    onlyPrivateOrPublic?: Visibility,
  ) {
    const balances = this.loadBalances(accountCompleteAddress) ?? new Map<string, Balance>()

    if (onlyPrivateOrPublic) {
      // Get existing balance for this token, or create a default one
      const existingBalance = balances.get(token) ?? { privateBalance: 0, publicBalance: 0 }

      if (onlyPrivateOrPublic === Visibility.PRIVATE) {
        // Only update private balance, keep existing public balance
        balances.set(token, {
          privateBalance: balance.privateBalance,
          publicBalance: existingBalance.publicBalance,
        })
      } else if (onlyPrivateOrPublic === Visibility.PUBLIC) {
        // Only update public balance, keep existing private balance
        balances.set(token, {
          privateBalance: existingBalance.privateBalance,
          publicBalance: balance.publicBalance,
        })
      }
    } else {
      // Update both balances as before
      balances.set(token, balance)
    }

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

  public static clear() {
    localStorage.removeItem(BALANCE_STORAGE_KEY)
  }
}
