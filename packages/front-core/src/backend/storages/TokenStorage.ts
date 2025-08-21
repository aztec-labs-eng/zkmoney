import { Balances, Token } from "@obsidion/sdk"
import { assert } from "ts-essentials"
import { AccountStorage, BalanceStorage, NetworkStorage, TOKENS_LOCAL_STORAGE_KEY } from "./"
import { IStorageAdapter } from "./adapter"

interface NetworkTokenData {
  [network: string]: [string, Token][] // Array of [address, Token] pairs
}

export class TokenStorage {
  private static instance: TokenStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): TokenStorage {
    if (!TokenStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      TokenStorage.instance = new TokenStorage(storage)
      console.log("TokenStorage instance created")
    }
    return TokenStorage.instance
  }

  public async loadTokensFromLocalStorage(): Promise<Map<string, Token>> {
    try {
      const network = (await NetworkStorage.get().getNetworkSync()).name
      const allTokens = await this.getAllNetworkTokens()
      const networkTokens = allTokens[network] || []
      return new Map(networkTokens)
    } catch (error) {
      console.error("Error loading tokens from storage:", error)
      return new Map<string, Token>()
    }
  }

  private async saveTokensToLocalStorage(tokens: Map<string, Token>) {
    const network = (await NetworkStorage.get().getNetworkSync()).name
    const allTokens = await this.getAllNetworkTokens()

    if (tokens) {
      // Ensure no duplicate tokens
      const uniqueTokens = Array.from(tokens.values())

      if (uniqueTokens.length !== tokens.size) {
        tokens = new Map(uniqueTokens.map((token) => [token.address, token]))
      }

      const tokensArray = Array.from(tokens.entries())
      allTokens[network] = tokensArray
      await this.storage.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(allTokens))
    } else {
      delete allTokens[network]
      if (Object.keys(allTokens).length === 0) {
        await this.storage.removeItem(TOKENS_LOCAL_STORAGE_KEY)
      } else {
        await this.storage.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(allTokens))
      }
    }
  }

  private async getAllNetworkTokens(): Promise<NetworkTokenData> {
    try {
      const stored = await this.storage.getItem(TOKENS_LOCAL_STORAGE_KEY)
      return stored ? JSON.parse(stored) : {}
    } catch (error) {
      console.error("Error loading tokens from storage:", error)
      return {}
    }
  }

  public async getAccountBalancesFromLocalStorage() {
    console.log("[tokenService.getBalancesFromLocalStorage]...")
    const currentAccount = await AccountStorage.get().getCurrentAccount()
    assert(currentAccount, "No account selected")
    const balances: Balances = {}

    // Get all tokens instead of account tokens
    const allTokens = await this.getTokens()

    // Loop through all tokens and get balances
    for (const token of allTokens) {
      const balance = await BalanceStorage.get().getBalance(
        currentAccount.completeAddress,
        token.address,
      )
      if (balance) {
        balances[token.address] = balance
      }
    }

    console.log("[tokenService.getBalancesFromLocalStorage] balances: ", balances)

    return balances
  }

  public async addTokenToAccount(token: Token) {
    console.log("[tokenService.addTokenToAccount]...")
    // Just add the token globally now
    await this.addToken(token)
  }

  public async removeTokenFromAccount(tokenAddress: string): Promise<void> {
    console.log("[tokenService.removeTokenFromAccount]...")
    // Just remove the token globally now
    await this.removeToken(tokenAddress)
  }

  public async addToken(token: Token) {
    console.log("[tokenService.addToken]...")
    const tokens = (await this.loadTokensFromLocalStorage()) ?? new Map<string, Token>()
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
    await this.saveTokensToLocalStorage(tokens)
  }

  public async removeToken(tokenAddress: string) {
    const tokens = await this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    tokens.delete(tokenAddress)
    await this.saveTokensToLocalStorage(tokens)
  }

  public async getCurrentAccountTokens(): Promise<Token[]> {
    const currentAccount = await AccountStorage.get().getCurrentAccount()
    assert(currentAccount, "No account selected")

    // Get all tokens
    const allTokens = await this.getTokens()

    // Filter tokens that have non-zero balances for the current account
    const tokensWithBalance = []
    for (const token of allTokens) {
      const balance = await BalanceStorage.get().getBalance(
        currentAccount.completeAddress,
        token.address,
      )
      // Only include tokens with non-zero balances
      if (balance && (balance.privateBalance > 0 || balance.publicBalance > 0)) {
        tokensWithBalance.push(token)
      }
    }

    return tokensWithBalance
  }

  public async getTokens(): Promise<Token[]> {
    const tokens = await this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    return Array.from(tokens.values())
  }

  public async clearTokensForCurrentNetwork() {
    await this.saveTokensToLocalStorage(new Map([]))
  }

  public async clear() {
    await this.storage.removeItem(TOKENS_LOCAL_STORAGE_KEY)
  }
}
