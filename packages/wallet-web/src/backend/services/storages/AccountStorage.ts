import { AccountState, SIGN_KEY_TYPE, WebAuthnData } from "src/types"
import { assert } from "ts-essentials"
import { NetworkStorage } from "./NetworkStorage"

export const ACCOUNT_STORAGE_KEY = "obsidion_accounts"

interface NetworkWalletData {
  accounts: [number, AccountState][]
  currentIndex?: number
}
interface WalletData {
  [network: string]: NetworkWalletData
}

export class AccountStorage {
  private static getNetworkWalletData(): WalletData {
    const data = localStorage.getItem(ACCOUNT_STORAGE_KEY)
    if (!data) {
      return {}
    }
    return JSON.parse(data)
  }

  private static saveNetworkWalletData(walletData: WalletData) {
    localStorage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(walletData))
  }

  private static getCurrentNetworkData(): NetworkWalletData {
    const network = NetworkStorage.getNetworkSync().name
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

  private static saveAccounts(accounts: Map<number, AccountState>) {
    const network = NetworkStorage.getNetworkSync().name
    const accountsArray = Array.from(accounts.entries())
    const walletData = this.getNetworkWalletData()
    walletData[network] = {
      ...walletData[network],
      accounts: accountsArray,
    }
    this.saveNetworkWalletData(walletData)
  }

  public static refreshAccounts() {
    const accountsMap = this.getAccountMap()
    this.saveAccounts(accountsMap)
  }

  public static updateAccount(completeAddress: string, accountState: AccountState) {
    console.log("[AccountStorage] Updating account:", completeAddress.slice(0, 10) + "...")
    const accounts = this.getAccounts()
    const accountIndex = accounts.findIndex(
      (account) => account.completeAddress === completeAddress,
    )
    assert(accountIndex !== -1, "Account not found")
    
    // Log transaction information specifically
    const previousTxCount = accounts[accountIndex].transactions.length;
    const newTxCount = accountState.transactions.length;
    
    if (previousTxCount !== newTxCount) {
      console.log(`[AccountStorage] Transaction count changed: ${previousTxCount} -> ${newTxCount}`);
    }
    
    // Log active transactions (those with queueId)
    const activeTxs = accountState.transactions.filter(tx => tx.queueId);
    if (activeTxs.length > 0) {
      console.log(`[AccountStorage] Active transactions: ${activeTxs.length}`, 
                 activeTxs.map(tx => ({ id: tx.queueId, status: tx.status, detailed: tx.detailedStatus })));
    }
    
    accounts[accountIndex] = accountState
    this.saveAccounts(new Map(accounts.map((account, index) => [index, account])))
    
    console.log("[AccountStorage] Account updated successfully")
    
    // Broadcast an event that the account was updated
    // This can help components react to changes
    const event = new CustomEvent('accountUpdated', { 
      detail: { accountId: completeAddress } 
    });
    window.dispatchEvent(event);
  }

  public static addWebauthnAccount(
    name: string,
    completeAddress: string,
    webauthnData: WebAuthnData,
  ) {
    const accountState: AccountState = {
      name,
      completeAddress,
      signKeyConfig: {
        type: SIGN_KEY_TYPE.WEB_AUTHN,
        webauthnData,
        ecdsaKey: "",
        schnorrKey: "",
        devKey: "",
      },
      tokens: [],
      transactions: [],
    }

    this.addAccount(accountState)
  }

  public static addDevAccount(name: string, completeAddress: string, devKey: string) {
    const accountState: AccountState = {
      name,
      completeAddress,
      signKeyConfig: {
        type: SIGN_KEY_TYPE.DEV,
        webauthnData: {
          credentialId: "",
          pubkey: "",
        },
        ecdsaKey: "",
        schnorrKey: "",
        devKey,
      },
      tokens: [],
      transactions: [],
    }
    this.addAccount(accountState)
  }

  public static addAccount(accountState: AccountState) {
    const accountsLen = this.getTotalAccountLen()
    const newIndex = accountsLen
    const accountsMap = this.getAccountMap()
    accountsMap.set(newIndex, accountState)
    if (newIndex === 0 && this.getCurrentIndex() === undefined) {
      this.setCurrentIndex(newIndex)
    }
    this.saveAccounts(accountsMap)
  }

  public static removeAccount(index: number) {
    const accountsMap = this.getAccountMap()
    if (!accountsMap.has(index)) {
      console.error("Account index does not exist")
      return
    }
    accountsMap.delete(index)
    const accountsLen = this.getTotalAccountLen()
    if (accountsLen === 0) {
      this.setCurrentIndex(undefined)
    } else if (this.getCurrentIndex() === index) {
      this.setCurrentIndex(0)
    }
    const currentIndex = this.getCurrentIndex()
    if (currentIndex === index) {
      this.setCurrentIndex(accountsLen > 0 ? 0 : undefined)
    } else if (currentIndex !== undefined && currentIndex > index) {
      this.setCurrentIndex(currentIndex - 1)
    }
    this.saveAccounts(accountsMap)
  }

  public static clearAllAccountsForCurrentNetwork(networkName: string) {
    const walletData = this.getNetworkWalletData()
    walletData[networkName] = {
      accounts: [],
      currentIndex: undefined,
    }

    this.saveNetworkWalletData(walletData)
  }

  public static setAccountName(index: number, name: string) {
    const accountsMap = this.getAccountMap()
    const account = this.getAccount(index)
    if (account) {
      account.name = name
      accountsMap.set(index, account)
      this.saveAccounts(accountsMap)
    }
  }

  public static getCurrentIndex(): number | undefined {
    return this.getCurrentNetworkData().currentIndex
  }

  public static setCurrentIndex(index: number | undefined) {
    const network = NetworkStorage.getNetworkSync().name
    const walletData = this.getNetworkWalletData()
    walletData[network] = {
      ...walletData[network],
      currentIndex: index,
    }
    this.saveNetworkWalletData(walletData)
  }

  public static getAccountMap(): Map<number, AccountState> {
    const networkData = this.getCurrentNetworkData()
    return new Map<number, AccountState>(networkData.accounts || [])
  }

  public static getAccounts(): AccountState[] {
    const accountMap = this.getAccountMap()
    return Array.from(accountMap.values())
  }

  public static getAccount(index: number): AccountState | undefined {
    const accountMap = this.getAccountMap()
    return accountMap.get(index)
  }

  public static getCurrentAccount(): AccountState | undefined {
    const currentIndex = this.getCurrentIndex()
    if (currentIndex === undefined) {
      return undefined
    }
    const accountMap = this.getAccountMap()
    return accountMap.get(currentIndex)
  }

  public static getTotalAccountLen(): number {
    const accountMap = this.getAccountMap()
    return accountMap.size
  }

  public static getSignKeyTypeForCurrentAccount(): SIGN_KEY_TYPE {
    const currentAccount = this.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.signKeyConfig.type
  }

  public static getTokens(): string[] {
    const currentAccount = this.getCurrentAccount()
    assert(currentAccount && currentAccount.tokens, "No tokens found")
    return currentAccount.tokens
  }

  public static getAccountName(): string {
    const currentAccount = this.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.name
  }

  public static async addToken(tokenToAdd: string) {
    console.log("addToken...: ", tokenToAdd)
    const currentAccount = this.getCurrentAccount()
    assert(currentAccount, "No account selected")

    // Only add the token if it doesn't already exist
    if (!currentAccount.tokens.includes(tokenToAdd)) {
      const updatedTokens = [...currentAccount.tokens, tokenToAdd]
      currentAccount.tokens = updatedTokens
      this.updateAccount(currentAccount.completeAddress, currentAccount)
    }
  }

  public static async removeToken(tokenToRemove: string) {
    console.log("removeToken...: ", tokenToRemove)
    const currentAccount = this.getCurrentAccount()
    assert(currentAccount, "No account selected")
    const updatedTokens = currentAccount.tokens.filter((token) => token !== tokenToRemove)
    currentAccount.tokens = updatedTokens

    this.updateAccount(currentAccount.completeAddress, currentAccount)
  }

  public static getWebAuthnDataForCurrentAccount(): WebAuthnData | undefined {
    const currentAccount = this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.signKeyConfig.webauthnData
  }

  public static getDevKeyForCurrentAccount(): string | undefined {
    const currentAccount = this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.signKeyConfig.devKey
  }
}
