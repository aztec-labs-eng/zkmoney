import { Balance, Visibility } from "@obsidion/sdk"
import { IStorageAdapter } from "./adapter"
import { BALANCE_STORAGE_KEY } from "./constants"

type SerializedBalance = { privateBalance: string; publicBalance: string }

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
      console.log("BalanceStorage instance created")
    }
    return BalanceStorage.instance
  }

  private async loadAllAccounts(): Promise<{
    [address: string]: { [token: string]: SerializedBalance }
  }> {
    const accounts = await this.storage.getItem(BALANCE_STORAGE_KEY)
    return accounts ? JSON.parse(accounts) : {}
  }

  private async loadBalances(
    accountCompleteAddress: string,
  ): Promise<Map<string, Balance> | undefined> {
    const accounts = await this.loadAllAccounts()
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

  private async saveBalances(accountCompleteAddress: string, balances: Map<string, Balance>) {
    const accounts = await this.loadAllAccounts()

    accounts[accountCompleteAddress] = Object.fromEntries(
      Array.from(balances.entries()).map(([token, balance]) => [
        token,
        {
          privateBalance: balance.privateBalance.toString(),
          publicBalance: balance.publicBalance.toString(),
        },
      ]),
    )

    await this.storage.setItem(BALANCE_STORAGE_KEY, JSON.stringify(accounts))
  }

  public async updateBalance(
    accountCompleteAddress: string,
    token: string,
    balance: Balance,
    onlyPrivateOrPublic?: Visibility,
  ) {
    const balances = (await this.loadBalances(accountCompleteAddress)) ?? new Map<string, Balance>()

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
  ): Promise<Balance | undefined> {
    const balances = (await this.loadBalances(accountCompleteAddress)) ?? new Map<string, Balance>()
    return balances.get(token)
  }

  public async clear() {
    await this.storage.removeItem(BALANCE_STORAGE_KEY)
  }
}
