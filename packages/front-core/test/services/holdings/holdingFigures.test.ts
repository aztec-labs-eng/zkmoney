// @vitest-environment node
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { zeroAddress, type Address } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { ETH_USD_MAX_PRICE_AGE_SECONDS } from "@oxide/oxide-client/eth_usd_price_feed.js"
import type { Holding } from "@obsidion/core/oxide"
import {
  HOLDING_PRICE_EVERY_MS,
  RATE_SCALE,
  RATE_WINDOW_BLOCKS,
  assetUsd,
  holdingPrices,
  holdingUsd,
  selectHoldingFigures,
} from "../../../src/core/services/holdings/holdingFigures"
import type {
  HoldingPrice,
  PricedHolding,
} from "../../../src/core/services/holdings/holdingFigures"
import type { LedgerMove } from "../../../src/engine/holdingLedger"
import { queries } from "../../../src/engine/query"
import type { QueryState } from "../../../src/engine/query"
import { memoryStore } from "../../../src/engine/store"
import { FakeL1 } from "../../oxide/pipeline/fakeL1"

const ONE = 10n ** 18n
const vault = (n: number) => `0x${String(n).padStart(2, "0").repeat(20)}` as Address
/** The vaults' asset: 6 decimals, as USDC under a Psm holding. */
const ASSET = vault(99)
const holdingOn = (address: string) =>
  ({ kind: "yield", held: { underlying: address } } as PricedHolding)

/**
 * An L1 whose vaults' share price is `now` at the head and `then` before it, which counts the most
 * vaults whose price it is answering at once.
 */
function vaultL1(vaults: Address[], now: bigint, then = ONE, head = 1_000_000n) {
  const l1 = new FakeL1({ factory: zeroAddress, table: zeroAddress, portals: [] })
  l1.head = head
  l1.token(ASSET, "USDC", 6)
  for (const v of vaults) {
    l1.vault(v, 18, (block) => (block === head ? now : then), ASSET)
    l1.symbols.set(v.toLowerCase(), "svUSDC")
  }
  const reading = new Set<string>()
  let mostAtOnce = 0
  l1.before = async (call) => {
    if (call.fn !== "convertToAssets") return
    reading.add(call.to!)
    mostAtOnce = Math.max(mostAtOnce, reading.size)
    await new Promise((resolve) => setTimeout(resolve, 1))
    reading.delete(call.to!)
  }
  return { l1, mostAtOnce: () => mostAtOnce }
}

function world(l1: FakeL1) {
  let t = 1_000
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => t })
  return {
    // A new client each call, as the page's factory gives.
    prices: holdingPrices(
      query,
      () => ({ ...l1.client }),
      () => t,
    ),
    pass: (ms: number) => (t += ms),
  }
}

/** The head, decimals, asset, symbol and price reads `l1` has answered. */
const readsOf = (l1: FakeL1) => [
  l1.count({ method: "eth_getBlockByNumber" }),
  l1.count({ fn: "decimals" }),
  l1.count({ fn: "asset" }),
  l1.count({ fn: "symbol" }),
  l1.count({ fn: "convertToAssets" }),
]

const GROWN = (1001n * ONE) / 1000n
const HEAD = 1_000_000n

describe("holdingPrices", () => {
  it("reads the head once a pass and three holdings at a time; the decimals and the symbols once", async () => {
    const vaults = [1, 2, 3, 4, 5].map(vault)
    const { l1, mostAtOnce } = vaultL1(vaults, GROWN)
    const { prices, pass } = world(l1)
    const read = () => Promise.all(vaults.map((v) => prices(holdingOn(v)).read()))

    const first = await read()
    expect(first).toMatchObject(
      vaults.map(() => ({
        sharePrice: GROWN,
        shareDecimals: 18,
        shareSymbol: "svUSDC",
        assetDecimals: 6,
        assetSymbol: "USDC",
      })),
    )
    // Each vault's decimals, symbol and asset, and the shared asset's decimals and symbol once.
    expect(readsOf(l1)).toEqual([1, 6, 5, 6, 10])
    expect(mostAtOnce()).toBe(3)

    await read()
    expect(readsOf(l1)).toEqual([1, 6, 5, 6, 10])

    pass(HOLDING_PRICE_EVERY_MS)
    await read()
    expect(readsOf(l1)).toEqual([2, 6, 5, 6, 20])
  })

  it.each([
    {
      case: "a falling price is negative",
      then: ONE,
      now: (999n * ONE) / 1000n,
      rate: 0.999 ** 52 - 1,
    },
    { case: "a zero earlier price has none", then: 0n, now: GROWN },
    { case: "a failed earlier read has none", then: ONE, now: GROWN, pruned: true },
    {
      case: "a vault younger than a window has none",
      then: ONE,
      now: GROWN,
      deployedAt: HEAD - RATE_WINDOW_BLOCKS + 1n,
    },
    {
      case: "a chain younger than a window has none",
      then: ONE,
      now: GROWN,
      head: RATE_WINDOW_BLOCKS,
    },
  ])("rate: $case", async ({ then, now, rate, pruned, deployedAt, head = HEAD }) => {
    const { l1 } = vaultL1([vault(1)], now, then, head)
    if (pruned) l1.failing = (call) => call.block === HEAD - RATE_WINDOW_BLOCKS
    if (deployedAt) l1.deployedAt.set(vault(1), deployedAt)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const price = await world(l1)
      .prices(holdingOn(vault(1)))
      .read()
    // Only a read that failed is logged; a vault with no price a window back is a state.
    expect(warn).toHaveBeenCalledTimes(pruned ? 1 : 0)

    expect(price).toMatchObject({ sharePrice: now, shareDecimals: 18, readAt: 1_000 })
    if (rate === undefined) expect(price.rate).toBeUndefined()
    else expect(Number(price.rate) / Number(RATE_SCALE)).toBeCloseTo(rate, 12)
    // The latest price, and the price a window before the head when the chain is that old.
    expect(l1.calls.filter((c) => c.fn === "convertToAssets").map((c) => c.block)).toEqual(
      head > RATE_WINDOW_BLOCKS ? [undefined, head - RATE_WINDOW_BLOCKS] : [undefined],
    )
  })

  it("fails a holding whose head or price read fails, and the next pass retries it in budget", async () => {
    const vaults = [1, 2, 3, 4].map(vault)
    const { l1, mostAtOnce } = vaultL1(vaults, GROWN)
    const { prices, pass } = world(l1)
    const read = async () =>
      (await Promise.allSettled(vaults.map((v) => prices(holdingOn(v)).read()))).map(
        (r) => r.status,
      )
    const spent = async (expected: string[]) => {
      const before = readsOf(l1)
      expect(await read()).toEqual(expected)
      return readsOf(l1).map((n, i) => n - before[i]!)
    }
    const ALL = vaults.map(() => "fulfilled")

    l1.failing = (call) => call.method === "eth_getBlockByNumber"
    await spent(vaults.map(() => "rejected"))
    l1.failing = () => false
    // The head is read again; the decimals, asset and symbol read beside the failed head are not.
    expect(await spent(ALL)).toEqual([1, 0, 0, 0, 8])
    expect(l1.count({ fn: "decimals" })).toBe(5)

    pass(HOLDING_PRICE_EVERY_MS)
    l1.failing = (call) => call.to === vaults[0] && call.fn === "convertToAssets" && !call.block
    expect(await spent(["rejected", ...ALL.slice(1)])).toEqual([1, 0, 0, 0, 8])
    expect(prices(holdingOn(vaults[0]!)).get()).toMatchObject({
      status: "ready",
      value: { sharePrice: GROWN },
      error: expect.anything(),
    })
    expect(mostAtOnce()).toBe(3)
  })
})

describe("a spot holding's price", () => {
  const WETH = vault(31)
  const WBTC = vault(32)
  const ETH_USD = vault(41)
  const BTC_USD = vault(42)
  const spotOn = (token: Address, feed: Address) =>
    ({
      kind: "spot",
      held: { underlying: token } as Holding["held"],
      spot: { price: { kind: "chainlink", feed }, path: [], maxSlippageBps: 200 },
    } satisfies PricedHolding)
  const spotL1 = () => {
    const l1 = new FakeL1({ factory: zeroAddress, table: zeroAddress, portals: [] })
    l1.head = HEAD
    l1.token(WETH, "WETH", 18)
    l1.token(WBTC, "WBTC", 8)
    l1.feed(ETH_USD, 1_930_61000000n)
    l1.feed(BTC_USD, 69_045_37000000n)
    return l1
  }

  it("reads a token once, then a head and each feed a pass: a share worth one asset", async () => {
    const l1 = spotL1()
    const { prices, pass } = world(l1)
    const read = () =>
      Promise.all([prices(spotOn(WETH, ETH_USD)).read(), prices(spotOn(WBTC, BTC_USD)).read()])
    const [eth, btc] = await read()
    expect([eth, btc]).toEqual([
      {
        sharePrice: ONE,
        shareDecimals: 18,
        shareSymbol: "WETH",
        assetDecimals: 18,
        assetSymbol: "WETH",
        usdPerAsset: 1_930_61n * (ONE / 100n),
        readAt: 1_000,
      },
      {
        sharePrice: 10n ** 8n,
        shareDecimals: 8,
        shareSymbol: "WBTC",
        assetDecimals: 8,
        assetSymbol: "WBTC",
        usdPerAsset: 69_045_37n * (ONE / 100n),
        readAt: 1_000,
      },
    ])
    expect(holdingUsd(ONE / 2n, eth)).toBe(965_305n * (ONE / 1000n))
    expect(holdingUsd(10n ** 6n, btc)).toBe(6_904_537n * (ONE / 10_000n))
    /** Each token's and feed's decimals, each token's symbol, the heads, and the feeds' answers. */
    const reads = () => [
      ...[WETH, WBTC].flatMap((to) => [
        l1.count({ to, fn: "decimals" }),
        l1.count({ to, fn: "symbol" }),
      ]),
      ...[ETH_USD, BTC_USD].map((to) => l1.count({ to, fn: "decimals" })),
      l1.count({ method: "eth_getBlockByNumber" }),
      l1.count({ fn: "latestRoundData" }),
    ]
    expect(reads()).toEqual([1, 1, 1, 1, 1, 1, 1, 2])
    expect([l1.count({ fn: "asset" }), l1.count({ fn: "convertToAssets" })]).toEqual([0, 0])

    pass(HOLDING_PRICE_EVERY_MS)
    await read()
    expect(reads()).toEqual([1, 1, 1, 1, 1, 1, 2, 4])
  })

  it("refuses a stale answer, and keeps the price it read before", async () => {
    const l1 = spotL1()
    const { prices, pass } = world(l1)
    const entry = prices(spotOn(WETH, ETH_USD))
    await entry.read()
    l1.feeds.get(ETH_USD)!.updatedAt -= ETH_USD_MAX_PRICE_AGE_SECONDS + 1n
    pass(HOLDING_PRICE_EVERY_MS)
    await expect(entry.read()).rejects.toMatchObject({ code: "move.priceUnread" })
    expect(entry.get()).toMatchObject({
      status: "ready",
      value: { usdPerAsset: 1_930_61n * (ONE / 100n) },
      error: expect.anything(),
    })
  })
})

describe("assetUsd", () => {
  it("values an asset with no dollar price at $1", () => {
    expect(assetUsd(5_000_000n, { assetDecimals: 6 })).toBe(5n * ONE)
  })
})

describe("selectHoldingFigures", () => {
  const SCOPE = "s"
  const line = { l2Token: "0xAB", holdingIds: ["fea-sky-v5", "fea-sky-v6"], kind: "yield" as const }
  const price: HoldingPrice = {
    sharePrice: (107n * ONE) / 100n,
    shareDecimals: 18,
    shareSymbol: "sUSDS",
    assetDecimals: 18,
    assetSymbol: "USDS",
    rate: RATE_SCALE / 20n,
    readAt: 1,
  }
  const ready: QueryState<HoldingPrice> = { status: "ready", value: price, refreshing: false }
  const balances = (atomic: bigint) => ({
    records: [{ scope: SCOPE, token: "0xab", atomic }],
    loaded: true,
    failed: false,
  })
  const moveIn = (holdingId: string, cost: bigint, shares: bigint): LedgerMove => ({
    id: holdingId,
    holdingId,
    direction: "in",
    amount: cost,
    phase: "claimed",
    quote: { conversionOut: cost },
    deposit: { amount: shares },
    startTime: 0,
    endTime: 1,
  })
  const moves = [
    moveIn("fea-sky-v5", 100n * ONE, 100n * ONE),
    moveIn("fea-sky-v6", 7n * ONE, 5n * ONE),
    moveIn("fea-vault-v6", 50n * ONE, 50n * ONE),
  ]

  it("values the shares at the price, and earns on the moves of every holding on the token", () => {
    expect(
      selectHoldingFigures(line, ready, balances(105n * ONE), SCOPE, moves, new Map()),
    ).toEqual({
      shares: 105n * ONE,
      rate: RATE_SCALE / 20n,
      value: (11235n * ONE) / 100n,
      earned: (11235n * ONE) / 100n - 107n * ONE,
      earnedUsd: (11235n * ONE) / 100n - 107n * ONE,
      earnedPending: false,
    })
  })

  it("earns a spot line its dollars less what they cost, a loss too, once replay has them", () => {
    const eth: QueryState<HoldingPrice> = {
      status: "ready",
      value: {
        sharePrice: ONE,
        shareDecimals: 18,
        shareSymbol: "WETH",
        assetDecimals: 18,
        assetSymbol: "WETH",
        usdPerAsset: 1_800n * ONE,
        readAt: 1,
      },
      refreshing: false,
    }
    const weth = { l2Token: "0xAB", holdingIds: ["weth"], kind: "spot" as const }
    // 0.1 ETH bought for 200 DAI, now worth $180.
    const bought = { ...moveIn("weth", 200n * ONE, ONE / 10n), quote: { conversionOut: ONE / 10n } }
    expect(
      selectHoldingFigures(weth, eth, balances(ONE / 10n), SCOPE, [bought], new Map()),
    ).toEqual({
      shares: ONE / 10n,
      value: ONE / 10n,
      earnedUsd: -20n * ONE,
      earnedPending: false,
    })
    // A fresh device holds shares its replay has not reached yet.
    expect(selectHoldingFigures(weth, eth, balances(ONE / 5n), SCOPE, [bought], new Map())).toEqual(
      { shares: ONE / 5n, value: ONE / 5n, earnedPending: false },
    )
  })

  it("keeps a price through a failed re-read, and has no value before the price or the shares", () => {
    const kept = { ...ready, error: new Error("down") }
    const held = balances(105n * ONE)
    expect(selectHoldingFigures(line, kept, held, SCOPE, moves, new Map()).value).toBe(
      (11235n * ONE) / 100n,
    )
    const failed: QueryState<HoldingPrice> = { status: "failed", error: new Error("down") }
    expect(selectHoldingFigures(line, failed, held, SCOPE, moves, new Map())).toEqual({
      shares: 105n * ONE,
      earnedPending: false,
    })
    const unread = { records: [], loaded: false, failed: false }
    expect(selectHoldingFigures(line, ready, unread, SCOPE, moves, new Map())).toEqual({
      rate: RATE_SCALE / 20n,
      earnedPending: false,
    })
  })
})
