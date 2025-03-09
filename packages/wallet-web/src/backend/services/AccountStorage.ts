import { AccountState, SIGN_KEY_TYPE, WebAuthnData } from "src/types"
import { assert } from "ts-essentials"

const STORAGE_KEY_PREFIX = "obsidion_wallet_"

const storageKey = {
  accounts: `${STORAGE_KEY_PREFIX}accounts`,
  currentIndex: `${STORAGE_KEY_PREFIX}current_index`,
  encKeyConfig: `${STORAGE_KEY_PREFIX}enc_key_config`,
}

export class AccountStorage {
  private static saveAccounts(accounts: Map<number, AccountState>) {
    const accountsArray = Array.from(accounts.entries())
    localStorage.setItem(storageKey.accounts, JSON.stringify(accountsArray))
  }

  public static refreshAccounts() {
    const accountsMap = this.getAccountMap()
    this.saveAccounts(accountsMap)
  }

  public static updateAccount(completeAddress: string, accountState: AccountState) {
    const accounts = this.getAccounts()
    const accountIndex = accounts.findIndex(
      (account) => account.completeAddress === completeAddress,
    )
    assert(accountIndex !== -1, "Account not found")
    accounts[accountIndex] = accountState
    this.saveAccounts(new Map(accounts.map((account, index) => [index, account])))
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
    const storedIndex = localStorage.getItem(storageKey.currentIndex)
    return storedIndex ? parseInt(storedIndex, 10) : undefined
  }

  public static setCurrentIndex(index: number | undefined) {
    if (index === undefined) {
      localStorage.removeItem(storageKey.currentIndex)
    } else {
      if (index >= 0 && index < this.getTotalAccountLen()) {
        localStorage.setItem(storageKey.currentIndex, index.toString())
      } else {
        console.error("Invalid account index")
      }
    }
  }

  public static getAccountMap(): Map<number, AccountState> {
    const accounts = localStorage.getItem(storageKey.accounts)
    if (accounts) {
      const accountsArray: [number, AccountState][] = JSON.parse(accounts)
      return new Map<number, AccountState>(accountsArray)
    }
    return new Map<number, AccountState>()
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

  public static removeToken(tokenToRemove: string) {
    let currentAccount = this.getCurrentAccount()
    assert(currentAccount, "No account selected")

    console.log("tokenToRemove in removeToken: ", tokenToRemove)

    console.log("currentAccount.tokens in removeToken: ", currentAccount.tokens)
    const updatedTokens = currentAccount.tokens.filter((token) => token !== tokenToRemove)
    console.log("updatedTokens in removeToken: ", updatedTokens)
    currentAccount.tokens = updatedTokens
    console.log("currentAccount.tokens in removeToken after filter: ", currentAccount.tokens)

    this.updateAccount(currentAccount.completeAddress, currentAccount)
  }

  public static getWebAuthnDataForCurrentAccount(): WebAuthnData | undefined {
    const currentAccount = this.getCurrentAccount()
    if (!currentAccount) return undefined
    return currentAccount.signKeyConfig.webauthnData
  }
}
