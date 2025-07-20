import { Balances, Token } from "src/types"
import { assert } from "ts-essentials"
import { AccountStorage } from "./AccountStorage"
import { BalanceStorage } from "./BalanceStorage"
import { NetworkStorage } from "./NetworkStorage"
import { StorageAdapter } from "./interfaces"
import { TOKENS_LOCAL_STORAGE_KEY } from "./constants"

interface NetworkTokenData {
  [network: string]: [string, Token][] // Array of [address, Token] pairs
}

export class TokenStorage {
  private static instance: TokenStorage | null = null
  private adapter: StorageAdapter
  private networkStorage: NetworkStorage
  private accountStorage: AccountStorage
  private balanceStorage: BalanceStorage

  private constructor(
    adapter: StorageAdapter,
    networkStorage: NetworkStorage,
    accountStorage: AccountStorage,
    balanceStorage: BalanceStorage,
  ) {
    this.adapter = adapter
    this.networkStorage = networkStorage
    this.accountStorage = accountStorage
    this.balanceStorage = balanceStorage
  }

  public static getInstance(
    adapter: StorageAdapter,
    networkStorage: NetworkStorage,
    accountStorage: AccountStorage,
    balanceStorage: BalanceStorage,
  ): TokenStorage {
    if (!TokenStorage.instance) {
      TokenStorage.instance = new TokenStorage(
        adapter,
        networkStorage,
        accountStorage,
        balanceStorage,
      )
    }
    return TokenStorage.instance
  }

  public loadTokensFromLocalStorage(): Map<string, Token> {
    try {
      const network = this.networkStorage.getNetworkSync().name
      const allTokens = this.getAllNetworkTokens()
      const networkTokens = allTokens[network] || []
      return new Map(networkTokens)
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error)
      return new Map<string, Token>()
    }
  }

  private saveTokensToLocalStorage(tokens: Map<string, Token>) {
    const network = this.networkStorage.getNetworkSync().name
    const allTokens = this.getAllNetworkTokens()

    if (tokens) {
      // Ensure no duplicate tokens
      const uniqueTokens = Array.from(tokens.values())

      if (uniqueTokens.length !== tokens.size) {
        tokens = new Map(uniqueTokens.map((token) => [token.address, token]))
      }

      const tokensArray = Array.from(tokens.entries())
      allTokens[network] = tokensArray
      this.adapter.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(allTokens))
    } else {
      delete allTokens[network]
      if (Object.keys(allTokens).length === 0) {
        this.adapter.removeItem(TOKENS_LOCAL_STORAGE_KEY)
      } else {
        this.adapter.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(allTokens))
      }
    }
  }

  private getAllNetworkTokens(): NetworkTokenData {
    try {
      const stored = this.adapter.getItem(TOKENS_LOCAL_STORAGE_KEY)
      return stored ? JSON.parse(stored) : {}
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error)
      return {}
    }
  }

  public async getAccountBalancesFromLocalStorage() {
    console.log("[tokenService.getBalancesFromLocalStorage]...")
    const currentAccount = this.accountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    const balances: Balances = {}

    // Get all tokens instead of account tokens
    const allTokens = this.getTokens()

    // Loop through all tokens and get balances
    allTokens.forEach((token) => {
      const balance = this.balanceStorage.getBalance(currentAccount.completeAddress, token.address)
      if (balance) {
        balances[token.address] = balance
      }
    })

    console.log("[tokenService.getBalancesFromLocalStorage] balances: ", balances)

    return balances
  }

  public async addTokenToAccount(token: Token) {
    console.log("[tokenService.addTokenToAccount]...")
    // Just add the token globally now
    this.addToken(token)
  }

  public async removeTokenFromAccount(tokenAddress: string): Promise<void> {
    console.log("[tokenService.removeTokenFromAccount]...")
    // Just remove the token globally now
    this.removeToken(tokenAddress)
  }

  public addToken(token: Token) {
    const tokens = this.loadTokensFromLocalStorage() ?? new Map<string, Token>()
    assert(token.name, "Token name is required")
    assert(token.symbol, "Token symbol is required")
    assert(token.decimals, "Token decimals are required")
    assert(token.address, "Token address is required")

    const existingTokenIndex = tokens.has(token.address)
    if (!existingTokenIndex) {
      tokens.set(token.address, token)
    } else {
      // Update the existing token if needed
      tokens.set(token.address, token)
    }
    this.saveTokensToLocalStorage(tokens)
  }

  public removeToken(tokenAddress: string) {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    tokens.delete(tokenAddress)
    this.saveTokensToLocalStorage(tokens)
  }

  public getCurrentAccountTokens(): Token[] {
    const currentAccount = this.accountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    // Get all tokens
    const allTokens = this.getTokens()

    // Filter tokens that have non-zero balances for the current account
    const tokensWithBalance = allTokens.filter((token) => {
      const balance = this.balanceStorage.getBalance(currentAccount.completeAddress, token.address)
      // Only include tokens with non-zero balances
      return balance && (balance.privateBalance > 0 || balance.publicBalance > 0)
    })

    return tokensWithBalance
  }

  public getTokens(): Token[] {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    return Array.from(tokens.values())
  }

  public clearTokensForCurrentNetwork() {
    this.saveTokensToLocalStorage(new Map([]))
  }

  public clear() {
    this.adapter.removeItem(TOKENS_LOCAL_STORAGE_KEY)
  }
}
