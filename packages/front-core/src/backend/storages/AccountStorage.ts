import { AccountState, WebAuthnData } from "src/types"
import { assert } from "ts-essentials"
import { NetworkStorage } from "./NetworkStorage"
import { AUTH_TYPE } from "@obsidion/kernel"
import { StorageAdapter } from "./interfaces"
import { ACCOUNT_STORAGE_KEY } from "./constants"

interface NetworkWalletData {
  accounts: [number, AccountState][]
  currentIndex?: number
}
interface WalletData {
  [network: string]: NetworkWalletData
}

export class AccountStorage {
  private static instance: AccountStorage | null = null
  private adapter: StorageAdapter
  private networkStorage: NetworkStorage

  private constructor(adapter: StorageAdapter, networkStorage: NetworkStorage) {
    this.adapter = adapter
    this.networkStorage = networkStorage
  }

  public static getInstance(
    adapter: StorageAdapter,
    networkStorage: NetworkStorage,
  ): AccountStorage {
    if (!AccountStorage.instance) {
      AccountStorage.instance = new AccountStorage(adapter, networkStorage)
    }
    return AccountStorage.instance
  }

  private getNetworkWalletData(): WalletData {
    const data = this.adapter.getItem(ACCOUNT_STORAGE_KEY)
    if (!data) {
      return {}
    }
    return JSON.parse(data)
  }

  private saveNetworkWalletData(walletData: WalletData) {
    this.adapter.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(walletData))
  }

  private getCurrentNetworkData(): NetworkWalletData {
    const network = this.networkStorage.getNetworkSync().name
    const walletData = this.getNetworkWalletData()
    if (!walletData[network]) {
      walletData[network] = {
        accounts: [],
        currentIndex: undefined,
      }
      this.saveNetworkWalletData(walletData)
    }
    return walletData[network]
  }

  private saveAccounts(accounts: Map<number, AccountState>) {
    const network = this.networkStorage.getNetworkSync().name
    const accountsArray = Array.from(accounts.entries())
    const walletData = this.getNetworkWalletData()
    walletData[network] = {
      ...walletData[network],
      accounts: accountsArray,
    }
    this.saveNetworkWalletData(walletData)
  }

  public refreshAccounts() {
    const accountsMap = this.getAccountMap()
    this.saveAccounts(accountsMap)
  }

  public updateAccount(completeAddress: string, accountState: AccountState) {
    console.log("[AccountStorage] Updating account:", completeAddress.slice(0, 10) + "...")
    const accounts = this.getAccounts()
    const accountIndex = accounts.findIndex(
      (account) => account.completeAddress === completeAddress,
    )
    assert(accountIndex !== -1, "Account not found")

    // Log transaction information specifically
    const previousTxCount = accounts[accountIndex].transactions.length
    const newTxCount = accountState.transactions.length

    if (previousTxCount !== newTxCount) {
      console.log(`[AccountStorage] Transaction count changed: ${previousTxCount} -> ${newTxCount}`)
    }

    // Log active transactions (those with queueId)
    const activeTxs = accountState.transactions.filter((tx) => tx.queueId)
    if (activeTxs.length > 0) {
      console.log(
        `[AccountStorage] Active transactions: ${activeTxs.length}`,
        activeTxs.map((tx) => ({ id: tx.queueId, status: tx.status, detailed: tx.detailedStatus })),
      )
    }

    accounts[accountIndex] = accountState
    this.saveAccounts(new Map(accounts.map((account, index) => [index, account])))

    console.log("[AccountStorage] Account updated successfully")

    // Broadcast an event that the account was updated
    // This can help components react to changes
    const event = new CustomEvent("accountUpdated", {
      detail: { accountId: completeAddress },
    })
    window.dispatchEvent(event)
  }

  public addWebauthnAccount(name: string, completeAddress: string, webauthnData: WebAuthnData) {
    const accountState: AccountState = {
      name,
      completeAddress,
      signKeyConfig: {
        type: AUTH_TYPE.WEB_AUTHN,
        webauthnData,
        ecdsaKey: "",
        schnorrKey: "",
        devKey: "",
      },
      transactions: [],
    }

    this.addAccount(accountState)
  }

  public addDevAccount(name: string, completeAddress: string, devKey: string) {
    const accountState: AccountState = {
      name,
      completeAddress,
      signKeyConfig: {
        type: AUTH_TYPE.DEV,
        webauthnData: {
          credentialId: "",
          pubkey: "",
        },
        ecdsaKey: "",
        schnorrKey: "",
        devKey,
      },
      transactions: [],
    }
    this.addAccount(accountState)
  }

  public addAccount(accountState: AccountState) {
    const accountsLen = this.getTotalAccountLen()
    const newIndex = accountsLen
    const accountsMap = this.getAccountMap()
    accountsMap.set(newIndex, accountState)
    if (newIndex === 0 && this.getCurrentIndex() === undefined) {
      this.setCurrentIndex(newIndex)
    }
    this.saveAccounts(accountsMap)
  }

  public removeAccount(index: number) {
    const accountsMap = this.getAccountMap()
    if (!accountsMap.has(index)) {
      console.error("Account index does not exist")
      return
    }
    // Delete the account
    accountsMap.delete(index)

    const accountsLen = this.getTotalAccountLen()
    let newIndex: number | undefined = undefined
    if (this.getCurrentIndex() === index) {
      newIndex = 0
    }
    const currentIndex = this.getCurrentIndex()
    if (currentIndex === index) {
      newIndex = accountsLen > 0 ? 0 : undefined
    } else if (currentIndex !== undefined && currentIndex > index) {
      newIndex = currentIndex - 1
    }
    this.setCurrentIndex(newIndex)
    // Use the array to get rid of the index gap
    this.saveAccounts(
      new Map<number, AccountState>(
        Array.from(accountsMap.values()).map((account, i) => [i, account]),
      ),
    )
    return newIndex
  }

  public clearAllAccountsForCurrentNetwork(networkName: string) {
    const walletData = this.getNetworkWalletData()
    walletData[networkName] = {
      accounts: [],
      currentIndex: undefined,
    }

    this.saveNetworkWalletData(walletData)
  }

  public setAccountName(index: number, name: string) {
    const accountsMap = this.getAccountMap()
    const account = this.getAccount(index)
    if (account) {
      account.name = name
      accountsMap.set(index, account)
      this.saveAccounts(accountsMap)
    }
  }

  public getCurrentIndex(): number | undefined {
    return this.getCurrentNetworkData().currentIndex
  }

  public setCurrentIndex(index: number | undefined) {
    const network = this.networkStorage.getNetworkSync().name
    const walletData = this.getNetworkWalletData()
    walletData[network] = {
      ...walletData[network],
      currentIndex: index,
    }
    this.saveNetworkWalletData(walletData)
  }

  public getAccountMap(): Map<number, AccountState> {
    const networkData = this.getCurrentNetworkData()
    return new Map<number, AccountState>(networkData.accounts || [])
  }

  public getAccounts(): AccountState[] {
    const accountMap = this.getAccountMap()
    return Array.from(accountMap.values())
  }

  public getAccount(index: number): AccountState | undefined {
    const accountMap = this.getAccountMap()
    return accountMap.get(index)
  }

  public getCurrentAccount(): AccountState | undefined {
    const currentIndex = this.getCurrentIndex()
    if (currentIndex === undefined) {
      return undefined
    }
    const accountMap = this.getAccountMap()
    return accountMap.get(currentIndex)
  }

  public getTotalAccountLen(): number {
    const accountMap = this.getAccountMap()
    return accountMap.size
  }

  public getSignKeyTypeForCurrentAccount(): AUTH_TYPE {
    const currentAccount = this.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.signKeyConfig.type
  }

  public getAccountName(): string {
    const currentAccount = this.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.name
  }

  public getWebAuthnDataForCurrentAccount(): WebAuthnData | undefined {
    const currentAccount = this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.signKeyConfig.webauthnData
  }

  public getDevKeyForCurrentAccount(): string | undefined {
    const currentAccount = this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.signKeyConfig.devKey
  }
}
