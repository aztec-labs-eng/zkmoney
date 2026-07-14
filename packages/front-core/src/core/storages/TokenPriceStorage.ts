import { TOKEN_PRICE_STORAGE_KEY } from "./constants"
import type { IStorageAdapter } from "./adapter"

export interface TokenPriceData {
  usd: number
  usd_24h_change: number
}

export interface StoredTokenPrices {
  [symbol: string]: TokenPriceData
}

export class TokenPriceStorage {
  private static instance: TokenPriceStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): TokenPriceStorage {
    if (!TokenPriceStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      TokenPriceStorage.instance = new TokenPriceStorage(storage)
    }
    return TokenPriceStorage.instance
  }

  public async getTokenPrice(symbol: string): Promise<TokenPriceData | undefined> {
    const saved = await this.storage.getItem(TOKEN_PRICE_STORAGE_KEY)
    if (saved !== null) {
      const prices: StoredTokenPrices = JSON.parse(saved)
      return prices[symbol.toLowerCase()]
    }
    return undefined
  }

  public async getAllTokenPrices(): Promise<StoredTokenPrices> {
    const saved = await this.storage.getItem(TOKEN_PRICE_STORAGE_KEY)
    if (saved !== null) {
      return JSON.parse(saved)
    }
    return {}
  }

  public async setTokenPrice(symbol: string, priceData: TokenPriceData): Promise<void> {
    const saved = await this.storage.getItem(TOKEN_PRICE_STORAGE_KEY)
    let prices: StoredTokenPrices = {}

    if (saved !== null) {
      prices = JSON.parse(saved)
    }

    prices[symbol.toLowerCase()] = priceData
    await this.storage.setItem(TOKEN_PRICE_STORAGE_KEY, JSON.stringify(prices))
  }

  public async setMultipleTokenPrices(pricesData: {
    [symbol: string]: TokenPriceData
  }): Promise<void> {
    const saved = await this.storage.getItem(TOKEN_PRICE_STORAGE_KEY)
    let prices: StoredTokenPrices = {}

    if (saved !== null) {
      prices = JSON.parse(saved)
    }

    // Merge new prices with existing ones (convert symbols to lowercase)
    Object.entries(pricesData).forEach(([symbol, data]) => {
      prices[symbol.toLowerCase()] = data
    })

    await this.storage.setItem(TOKEN_PRICE_STORAGE_KEY, JSON.stringify(prices))
  }

  public async clearTokenPrices(): Promise<void> {
    await this.storage.setItem(TOKEN_PRICE_STORAGE_KEY, JSON.stringify({}))
  }
}
