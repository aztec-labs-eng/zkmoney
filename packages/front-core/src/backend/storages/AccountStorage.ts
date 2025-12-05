import { AccountState, WebAuthnData, EcdsaR256Data } from "src/types"
import { assert } from "ts-essentials"
import { NetworkStorage } from "./NetworkStorage"
import { AUTH_TYPE } from "@obsidion/sdk"
import { ACCOUNT_STORAGE_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"
import { globalEventEmitter } from "../services"

interface NetworkWalletData {
  accounts: [number, AccountState][]
  currentIndex?: number
}
interface WalletData {
  [network: string]: NetworkWalletData
}

export class AccountStorage {
  private static instance: AccountStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): AccountStorage {
    if (!AccountStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      AccountStorage.instance = new AccountStorage(storage)
    }
    return AccountStorage.instance
  }

  private async getNetworkWalletData(): Promise<WalletData> {
    const data = await this.storage.getItem(ACCOUNT_STORAGE_KEY)
    if (!data) {
      return {}
    }
    return JSON.parse(data)
  }

  private async saveNetworkWalletData(walletData: WalletData) {
    await this.storage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(walletData))
  }

  private async getCurrentNetworkData(): Promise<NetworkWalletData> {
    const network = (await NetworkStorage.get().getNetwork()).name
    const walletData = await this.getNetworkWalletData()
    if (!walletData[network]) {
      walletData[network] = {
        accounts: [],
        currentIndex: undefined,
      }
      await this.saveNetworkWalletData(walletData)
    }
    return walletData[network]
  }

  private async saveAccounts(accounts: Map<number, AccountState>) {
    const accountsArray = Array.from(accounts.entries())
    const walletData = await this.getNetworkWalletData()
    const network = (await NetworkStorage.get().getNetwork()).name
    walletData[network] = {
      ...walletData[network],
      accounts: accountsArray,
    }
    await this.saveNetworkWalletData(walletData)
  }

  public async refreshAccounts() {
    const accountsMap = await this.getAccountMap()
    this.saveAccounts(accountsMap)
  }

  public async updateAccount(completeAddress: string, accountState: AccountState) {
    console.log("[AccountStorage] Updating account:", completeAddress.slice(0, 10) + "...")
    const accounts = await this.getAccounts()
    const accountIndex = accounts.findIndex(
      (account) => account.completeAddress === completeAddress,
    )
    assert(accountIndex !== -1, "Account not found")

    const previousTxCount = accounts[accountIndex].transactions.length
    const newTxCount = accountState.transactions.length

    // Log active transactions (those with queueId)
    const activeTxs = accountState.transactions.filter((tx) => tx.queueId)
    if (activeTxs.length > 0) {
      console.log(
        `[AccountStorage] Active transactions: ${activeTxs.length}`,
        activeTxs.map((tx) => ({ id: tx.queueId, status: tx.status, detailed: tx.detailedStatus })),
      )
    }

    accounts[accountIndex] = accountState
    await this.saveAccounts(new Map(accounts.map((account, index) => [index, account])))

    // Log transaction information specifically
    console.log(
      `[AccountStorage] Account updated successfully${
        previousTxCount !== newTxCount
          ? `, transaction count changed: ${previousTxCount} -> ${newTxCount}`
          : ""
      }`,
    )

    // Broadcast an event that the account was updated
    // This can help components react to changes
    globalEventEmitter.emitAccountUpdated({ accountId: completeAddress })
  }

  public async addWebauthnAccount(
    name: string,
    completeAddress: string,
    webauthnData: WebAuthnData,
    salt: string,
  ) {
    const accountState: AccountState = {
      name,
      completeAddress,
      salt,
      signKeyConfig: {
        type: AUTH_TYPE.WEB_AUTHN,
        webauthnData,
        ecdsaK256Key: "",
        ecdsaR256Data: { publicKeyX: "", publicKeyY: "" },
        schnorrKey: "",
        devKey: "",
      },
      transactions: [],
    }

    await this.addAccount(accountState)
  }

  public async addDevAccount(name: string, completeAddress: string, devKey: string) {
    const accountState: AccountState = {
      name,
      completeAddress,
      salt: "",
      signKeyConfig: {
        type: AUTH_TYPE.DEV,
        webauthnData: {
          credentialId: "",
          pubkey: "",
        },
        ecdsaK256Key: "",
        ecdsaR256Data: { publicKeyX: "", publicKeyY: "" },
        schnorrKey: "",
        devKey,
      },
      transactions: [],
    }
    await this.addAccount(accountState)
  }

  public async addEcdsaR256Account(
    name: string,
    completeAddress: string,
    ecdsaR256Data: EcdsaR256Data,
    salt: string,
  ) {
    const accountState: AccountState = {
      name,
      completeAddress,
      salt,
      signKeyConfig: {
        type: AUTH_TYPE.ECDSA_R256,
        webauthnData: {
          credentialId: "",
          pubkey: "",
        },
        ecdsaK256Key: "",
        ecdsaR256Data,
        schnorrKey: "",
        devKey: "",
      },
      transactions: [],
    }
    await this.addAccount(accountState)
  }

  public async addAccount(accountState: AccountState) {
    const accountsLen = await this.getTotalAccountLen()
    const newIndex = accountsLen
    const accountsMap = await this.getAccountMap()
    accountsMap.set(newIndex, accountState)
    if (newIndex === 0 && (await this.getCurrentIndex()) === undefined) {
      await this.setCurrentIndex(newIndex)
    }
    await this.saveAccounts(accountsMap)
  }

  public async removeAccount(index: number) {
    const accountsMap = await this.getAccountMap()
    if (!accountsMap.has(index)) {
      console.error("Account index does not exist")
      return
    }
    // Delete the account
    accountsMap.delete(index)

    const accountsLen = await this.getTotalAccountLen()
    let newIndex: number | undefined = undefined
    if ((await this.getCurrentIndex()) === index) {
      newIndex = 0
    }
    const currentIndex = await this.getCurrentIndex()
    if (currentIndex === index) {
      newIndex = accountsLen > 0 ? 0 : undefined
    } else if (currentIndex !== undefined && currentIndex > index) {
      newIndex = currentIndex - 1
    }
    await this.setCurrentIndex(newIndex)
    // Use the array to get rid of the index gap
    await this.saveAccounts(
      new Map<number, AccountState>(
        Array.from(accountsMap.values()).map((account, i) => [i, account]),
      ),
    )
    return newIndex
  }

  public async clearAllAccountsForCurrentNetwork(networkName: string) {
    const walletData = await this.getNetworkWalletData()
    walletData[networkName] = {
      accounts: [],
      currentIndex: undefined,
    }

    await this.saveNetworkWalletData(walletData)
  }

  public async setAccountName(index: number, name: string) {
    const accountsMap = await this.getAccountMap()
    const account = await this.getAccount(index)
    if (account) {
      account.name = name
      accountsMap.set(index, account)
      await this.saveAccounts(accountsMap)
    }
  }

  public async getCurrentIndex(): Promise<number | undefined> {
    return (await this.getCurrentNetworkData()).currentIndex
  }

  public async setCurrentIndex(index: number | undefined) {
    const walletData = await this.getNetworkWalletData()
    const network = (await NetworkStorage.get().getNetwork()).name
    walletData[network] = {
      ...walletData[network],
      currentIndex: index,
    }
    await this.saveNetworkWalletData(walletData)
  }

  public async getAccountMap(): Promise<Map<number, AccountState>> {
    const networkData = await this.getCurrentNetworkData()
    return new Map<number, AccountState>(networkData.accounts || [])
  }

  public async getAccounts(): Promise<AccountState[]> {
    const accountMap = await this.getAccountMap()
    return Array.from(accountMap.values())
  }

  public async getAccount(index: number): Promise<AccountState | undefined> {
    const accountMap = await this.getAccountMap()
    return accountMap.get(index)
  }

  public async getCurrentAccount(): Promise<AccountState | undefined> {
    const currentIndex = await this.getCurrentIndex()
    if (currentIndex === undefined) {
      return undefined
    }
    const accountMap = await this.getAccountMap()
    return accountMap.get(currentIndex)
  }

  public async getTotalAccountLen(): Promise<number> {
    const accountMap = await this.getAccountMap()
    return accountMap.size
  }

  public async getSignKeyTypeForCurrentAccount(): Promise<AUTH_TYPE> {
    const currentAccount = await this.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.signKeyConfig.type
  }

  public async getAccountName(): Promise<string> {
    const currentAccount = await this.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.name
  }

  public async getWebAuthnDataForCurrentAccount(): Promise<WebAuthnData | undefined> {
    const currentAccount = await this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.signKeyConfig.webauthnData
  }

  public async getDevKeyForCurrentAccount(): Promise<string | undefined> {
    const currentAccount = await this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.signKeyConfig.devKey
  }

  public async getSaltForCurrentAccount(): Promise<string | undefined> {
    const currentAccount = await this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.salt
  }

  public async getEcdsaR256DataForCurrentAccount(): Promise<EcdsaR256Data | undefined> {
    const currentAccount = await this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.signKeyConfig.ecdsaR256Data
  }
}
