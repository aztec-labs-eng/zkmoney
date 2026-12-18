// The account's Invest as the app reads it, and the investing assets' tokens the feed keeps out of
// the dollar balance, and what an Invest deposit address took in.
import type {
  DepositTokens,
  InvestLine,
  QueryState,
  SipaDeposit,
  SpotAsset,
  SpotPriceRead,
} from "@obsidion/front-core/headless"
import { memoryStore } from "@obsidion/front-core/headless"
import type { AssetWords } from "@obsidion/config-client"
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import { selectInvestView, type InvestDepositGate } from "../src/app/invest"
import { selectInvestDepositView, type InvestDepositFacts } from "../src/app/investDeposit"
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
// An account with nothing owed.
const SETTLED: InvestDepositGate = {
  named: true,
  claimPending: false,
  depositOwed: false,
  settling: false,
}
const line = (over: Partial<InvestLine["lines"][number]> = {}): InvestLine => ({
  lines: [{ asset: ETH, ...over }],
  hydrated: over.units !== undefined,
  failed: false,
})

describe("selectInvestView", () => {
  it("holds Invest back until the first balance, then opens it for a listed asset", () => {
    const view = (first: boolean) =>
      selectInvestView(
        line(),
        ready([]),
        ready(new Map()),
        first,
        ["eth"],
        WORDS,
        undefined,
        SETTLED,
      )
    expect(view(false).available).toBe(false)
    expect(view(true).available).toBe(true)
  })

  it("opens Invest for a delisted asset the account holds, and gives it no words", () => {
    const held = line({ units: 1n, delisted: true })
    const view = selectInvestView(
      held,
      ready([]),
      ready(new Map()),
      true,
      [],
      WORDS,
      undefined,
      SETTLED,
    )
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
      undefined,
      SETTLED,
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
    const unpriced = selectInvestView(
      line(),
      failed,
      PENDING,
      true,
      ["eth"],
      WORDS,
      undefined,
      SETTLED,
    )
    expect(unpriced.lines[0]?.priceFailed).toBe(true)
    const kept = selectInvestView(
      line({ price: PRICE }),
      failed,
      PENDING,
      true,
      ["eth"],
      WORDS,
      undefined,
      SETTLED,
    )
    expect(kept.lines[0]?.priceFailed).toBeUndefined()
    expect(kept.lines[0]?.move).toBeUndefined()
  })

  it("routes Deposit, Withdraw and Add money's coin by what the account owes", () => {
    const tokens: Pick<DepositTokens, "options" | "offered"> = {
      options: [{ address: WETH, symbol: "WETH", decimals: 18, settlesIn: WETH, swapped: false }],
      offered: [],
    }
    const view = (held: InvestLine, read: typeof tokens | undefined, gate = SETTLED) =>
      selectInvestView(held, ready([]), PENDING, true, ["eth"], WORDS, read, gate).lines[0]
    expect(view(line({ units: 1n }), tokens)).toMatchObject({
      deposit: "sheet",
      withdraw: true,
      coin: { symbol: "WETH" },
    })
    // An account owing its registration deposits through Add money, which lists no investing asset.
    const owed = view(line({ units: 1n }), tokens, {
      ...SETTLED,
      depositOwed: true,
      settling: true,
    })
    expect(owed?.deposit).toBe("page")
    expect(owed?.coin).toBeUndefined()
    // With the tokens unread and none held, the line offers neither.
    const bare = view(line({ units: 0n }), undefined)
    expect([bare?.deposit, bare?.withdraw, bare?.coin]).toEqual([undefined, undefined, undefined])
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

describe("selectInvestDepositView", () => {
  const PORTAL = "0x00000000000000000000000000000000000000b1"
  const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
  const held: InvestDepositFacts = {
    id: "eth",
    asset: {
      held: { underlying: WETH, portal: PORTAL },
      decimals: 18,
    } as InvestDepositFacts["asset"],
    symbol: "WETH",
    coins: [NATIVE, WETH],
    // A 0.001 fee, and at most 1 credited.
    facts: { sweepFeeAtomic: 10n ** 15n, txAmountCap: 10n ** 18n },
  }
  const address = "0x00000000000000000000000000000000000000ab"
  const handed = { address: { address }, failed: false }
  const ether = (wei: bigint) => String(wei)

  it("shows ether waiting at the address as what Invest gets less the fee, and refuses past the cap", () => {
    const record = { heldBalances: { [NATIVE.toLowerCase()]: ether(10n ** 17n) } } as SipaDeposit
    const view = selectInvestDepositView(held, handed, 10n ** 17n, record)
    expect(view).toMatchObject({ address: getAddress(address), funded: true })
    expect(view.arriving).toContain("0.099")
    expect(view.arrived).toBeUndefined()
    const over = 2n * 10n ** 18n
    expect(selectInvestDepositView(held, handed, over, record).overLimit).toBe(true)
  })

  it("shows what reached Invest once the sweep to the asset's portal landed, and not before", () => {
    const sweep = { portal: PORTAL, netAmount: ether(99n * 10n ** 15n), fee: ether(10n ** 15n) }
    const swept = { sweeps: [sweep], phase: "sweeping" } as unknown as SipaDeposit
    expect(selectInvestDepositView(held, handed, 10n ** 17n, swept).arrived).toBeUndefined()
    const claimed = {
      ...swept,
      phase: "claimed",
      claimedInboxIndexes: [1],
    } as unknown as SipaDeposit
    expect(selectInvestDepositView(held, handed, 10n ** 17n, claimed).arrived).toContain("0.099")
  })
})
