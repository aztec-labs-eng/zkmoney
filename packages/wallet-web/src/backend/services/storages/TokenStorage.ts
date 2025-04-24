import { Balances, Token } from "src/types"
import { assert } from "ts-essentials"
import { AccountStorage, BalanceStorage, NetworkStorage } from "./"

export const TOKENS_LOCAL_STORAGE_KEY = "obsidion_tokens"

interface NetworkTokenData {
  [network: string]: [string, Token][] // Array of [address, Token] pairs
}

export class TokenStorage {
  public static loadTokensFromLocalStorage(): Map<string, Token> {
    try {
      const network = NetworkStorage.getNetworkSync().name
      const allTokens = this.getAllNetworkTokens()
      const networkTokens = allTokens[network] || []
      return new Map(networkTokens)
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error)
      return new Map<string, Token>()
    }
  }

  private static saveTokensToLocalStorage(tokens: Map<string, Token>) {
    const network = NetworkStorage.getNetworkSync().name
    const allTokens = this.getAllNetworkTokens()

    if (tokens) {
      // Ensure no duplicate tokens
      const uniqueTokens = Array.from(tokens.values())

      if (uniqueTokens.length !== tokens.size) {
        tokens = new Map(uniqueTokens.map((token) => [token.address, token]))
      }

      const tokensArray = Array.from(tokens.entries())
      allTokens[network] = tokensArray
      localStorage.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(allTokens))
    } else {
      delete allTokens[network]
      if (Object.keys(allTokens).length === 0) {
        localStorage.removeItem(TOKENS_LOCAL_STORAGE_KEY)
      } else {
        localStorage.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(allTokens))
      }
    }
  }

  private static getAllNetworkTokens(): NetworkTokenData {
    try {
      const stored = localStorage.getItem(TOKENS_LOCAL_STORAGE_KEY)
      return stored ? JSON.parse(stored) : {}
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error)
      return {}
    }
  }

  public static async getAccountBalancesFromLocalStorage() {
    console.log("[tokenService.getBalancesFromLocalStorage]...")
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    const balances: Balances = {}

    currentAccount.tokens.forEach((token) => {
      const balance = BalanceStorage.getBalance(currentAccount.completeAddress, token)
      if (balance) {
        balances[token] = balance
      }
    })

    console.log("[tokenService.getBalancesFromLocalStorage] balances: ", balances)

    return balances
  }

  public static async addTokenToAccount(token: Token) {
    console.log("[tokenService.addTokenToAccount]...")

    await AccountStorage.addToken(token.address)
    this.addToken(token)
  }

  public static async removeTokenFromAccount(tokenAddress: string): Promise<void> {
    console.log("[tokenService.removeTokenFromAccount]...")
    await AccountStorage.removeToken(tokenAddress.toLowerCase())
    this.removeToken(tokenAddress)
  }

  public static addToken(token: Token) {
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

  public static removeToken(tokenAddress: string) {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    tokens.delete(tokenAddress)
    this.saveTokensToLocalStorage(tokens)
  }

  public static getCurrentAccountTokens(): Token[] {
    const accountTokens = AccountStorage.getTokens()
    const tokens = this.getTokens()
    const currentAccountTokens = tokens.filter((token) => accountTokens.includes(token.address))

    return currentAccountTokens
  }

  public static getTokens(): Token[] {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    return Array.from(tokens.values())
  }
}
