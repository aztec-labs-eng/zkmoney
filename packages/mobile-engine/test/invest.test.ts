// The account's Invest as the app reads it, and the investing assets' tokens the feed keeps out of
// the dollar balance.
import type {
  InvestLine,
  QueryState,
  SpotAsset,
  SpotPriceRead,
} from "@obsidion/front-core/headless"
import { memoryStore } from "@obsidion/front-core/headless"
import type { AssetWords } from "@obsidion/config-client"
import { describe, expect, it } from "vitest"
import { selectInvestView } from "../src/app/invest"
import { savingsFeedContext } from "../src/app/savings"

const WETH = "0x00000000000000000000000000000000000000e7"
const ETH = {
  id: "eth",
  kind: "spot",
  l2Token: "0x00000000000000000000000000000000000000a2",
  held: { underlying: WETH },
  price: { kind: "defillama", coin: `ethereum:${WETH}` },
  decimals: 18,
  txAmountCap: 10n ** 20n,
} as unknown as SpotAsset
const WORDS: Record<string, AssetWords> = {
  eth: {
    name: "Ether",
    symbol: "ETH",
    about: "Ethereum's coin.",
    priceFrom: "DefiLlama",
    risk: "Up or down",
  },
}
const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const PENDING = { status: "pending", refreshing: false } as const
// $2,000.00 at 8 decimals.
const PRICE = { usd: 2_000n * 10n ** 8n, at: 1 }
const line = (over: Partial<InvestLine["lines"][number]> = {}): InvestLine => ({
  lines: [{ asset: ETH, ...over }],
  hydrated: over.units !== undefined,
  failed: false,
})

describe("selectInvestView", () => {
  it("holds Invest back until the first balance, then opens it for a listed asset", () => {
    const view = (first: boolean) =>
      selectInvestView(line(), ready([]), ready(new Map()), first, ["eth"], WORDS)
    expect(view(false).available).toBe(false)
    expect(view(true).available).toBe(true)
  })

  it("opens Invest for a delisted asset the account holds, and gives it no words", () => {
    const held = line({ units: 1n, delisted: true })
    const view = selectInvestView(held, ready([]), ready(new Map()), true, [], WORDS)
    expect(view.available).toBe(true)
    expect(view.lines[0]?.words).toBeUndefined()
    expect(view.lines[0]?.delisted).toBe(true)
  })

  it("shows the units held, their worth, the price and the day's move", () => {
    const units = 5n * 10n ** 16n
    const held = line({ units, price: PRICE, value: 100n * 10n ** 18n })
    const [eth] = selectInvestView(
      held,
      ready([]),
      ready(new Map([["eth", 418]])),
      true,
      ["eth"],
      WORDS,
    ).lines
    expect(eth).toMatchObject({
      id: "eth",
      symbol: "ETH",
      units: units.toString(),
      decimals: 18,
      value: { atomic: (100n * 10n ** 18n).toString() },
      move: { direction: "up", percent: "4.18" },
    })
    expect(eth?.words?.name).toBe("Ether")
    expect(eth?.price).toBeDefined()
    expect(eth?.unitsText).toBeDefined()
    expect(eth?.priceFailed).toBeUndefined()
  })

  it("marks a failed price read only while no price is held", () => {
    const failed: QueryState<readonly SpotPriceRead[]> = ready([{ asset: ETH, failed: true }])
    const unpriced = selectInvestView(line(), failed, PENDING, true, ["eth"], WORDS)
    expect(unpriced.lines[0]?.priceFailed).toBe(true)
    const kept = selectInvestView(line({ price: PRICE }), failed, PENDING, true, ["eth"], WORDS)
    expect(kept.lines[0]?.priceFailed).toBeUndefined()
    expect(kept.lines[0]?.move).toBeUndefined()
  })
})

describe("savingsFeedContext", () => {
  const context = (spots: QueryState<readonly SpotAsset[]>) =>
    savingsFeedContext(
      memoryStore(ready({ holdings: [] }) as never).readonly,
      memoryStore(spots).readonly,
      memoryStore(PENDING as never).readonly,
      memoryStore({ sharesReadAt: new Map() } as never).readonly,
      memoryStore<number | undefined>(1).readonly,
      undefined,
    ).get()

  it("keeps an investing asset's token out of the dollar balance once the assets are read", () => {
    const read = context(ready([ETH]))
    expect(read.investTokens?.has(WETH)).toBe(true)
    expect(read.savingsUnknown).toBeUndefined()
  })

  it("places no swept deposit until the investing assets are read", () => {
    expect(context(PENDING).savingsUnknown).toBe(true)
  })
})
