import { assert } from "ts-essentials"
import { Token } from "../services/TokenService.js"
import { NetworkStorage } from "./NetworkStorage.js"
import { TOKENS_LOCAL_STORAGE_KEY } from "./constants.js"
import { IStorageAdapter } from "./adapter.js"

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
    }
    return TokenStorage.instance
  }

  public async loadTokensFromLocalStorage(): Promise<Map<string, Token>> {
    try {
      const network = (await NetworkStorage.get().getNetwork()).name
      const allTokens = await this.getAllNetworkTokens()
      const networkTokens = allTokens[network] || []
      return new Map(networkTokens)
    } catch (error) {
      console.error("Error loading tokens from storage:", error)
      return new Map<string, Token>()
    }
  }

  private async saveTokensToLocalStorage(tokens: Map<string, Token>) {
    const network = (await NetworkStorage.get().getNetwork()).name
    const allTokens = await this.getAllNetworkTokens()

    if (tokens) {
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

  public async addToken(token: Token) {
    const tokens = (await this.loadTokensFromLocalStorage()) ?? new Map<string, Token>()
    assert(token.name, "Token name is required")
    assert(token.symbol, "Token symbol is required")
    assert(token.decimals, "Token decimals are required")
    assert(token.address, "Token address is required")

    tokens.set(token.address, token)
    await this.saveTokensToLocalStorage(tokens)
  }

  public async removeToken(tokenAddress: string) {
    const tokens = await this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    tokens.delete(tokenAddress)
    await this.saveTokensToLocalStorage(tokens)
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
