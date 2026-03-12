export interface ExchangeRate {
  rateNum: bigint
  rateDen: bigint
}

export interface PriceProvider {
  getRate(): Promise<ExchangeRate>
}

export class StaticPriceProvider implements PriceProvider {
  constructor(private rateNum: bigint, private rateDen: bigint) {}

  async getRate(): Promise<ExchangeRate> {
    return { rateNum: this.rateNum, rateDen: this.rateDen }
  }
}

const DECIMAL_SCALE = 1_000_000n

export class CoinGeckoPriceProvider implements PriceProvider {
  private cachedRate: ExchangeRate | null = null

  constructor(private apiKey: string, private fallback: StaticPriceProvider) {}

  async getRate(): Promise<ExchangeRate> {
    if (this.cachedRate) {
      return this.cachedRate
    }

    try {
      const res = await fetch(
        "https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd",
        { headers: { "x-cg-demo-api-key": this.apiKey } },
      )

      if (!res.ok) {
        throw new Error(`CoinGecko API returned ${res.status}`)
      }

      const data = (await res.json()) as { ethereum: { usd: number } }
      const price = data.ethereum.usd
      const rateNum = BigInt(Math.round(price * Number(DECIMAL_SCALE)))
      this.cachedRate = { rateNum, rateDen: DECIMAL_SCALE }
      return this.cachedRate
    } catch {
      return this.fallback.getRate()
    }
  }
}
