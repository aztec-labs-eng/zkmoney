// The account's Invest as the app reads it, and the investing assets' tokens the feed keeps out of
// the dollar balance, and what an Invest deposit address took in.
import type {
  DepositTokens,
  InvestLine,
  QueryState,
  SipaDeposit,
  SpotAsset,
} from "@obsidion/front-core/headless"
import {
  assetPrices,
  defillamaPrices,
  memoryStore,
  queries,
  spotPrices,
} from "@obsidion/front-core/headless"
import { createPace } from "@obsidion/core/cadence"
import type { AssetWords } from "@obsidion/config-client"
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import {
  dayChanges,
  fetchWithin,
  investChart,
  onceRead,
  readInvest,
  selectInvestView,
  type InvestDepositGate,
} from "../src/app/invest"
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
// Balances this session read, so a figure is final.
const READ = { syncing: false, readTokens: new Set([ETH.l2Token]) }
const line = (over: Partial<InvestLine["lines"][number]> = {}): InvestLine => ({
  lines: [{ asset: ETH, ...over }],
  hydrated: over.units !== undefined,
  failed: false,
})

describe("investChart", () => {
  it("keeps the day's move when the chart read fails, as the web's asset page does", async () => {
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
    })
    const prices = assetPrices(query, {
      price: async () => PRICE,
      dayChange: async () => -418,
      chart: async () => {
        throw new Error("no chart")
      },
    })
    const reads = { spotAssets: query("assets", { load: async () => [ETH] })(), now: () => 0 }
    const chart = await investChart(
      { ...reads, assetPrices: prices },
      { id: "eth", timeframe: "1D" },
    )
    expect(chart).toEqual({
      failed: true,
      move: { direction: "down", percent: "4.18", range: "1D" },
    })
  })
})

describe("fetchWithin", () => {
  /** A source that never answers, and ends only with its request's signal, as `fetch` does. */
  const silent: typeof fetch = (_input, init) =>
    new Promise((_, reject) => {
      const signal = init?.signal
      signal?.addEventListener("abort", () => reject(signal.reason))
    })

  it("fails a price the source never answers, so the asset shows as not priced", async () => {
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
    })
    const spotAssets = query("assets", { load: async () => [ETH] })()
    const source = defillamaPrices("https://prices.test", () => 0, fetchWithin(20, silent))
    const read = await spotPrices(query, spotAssets, assetPrices(query, source)).read()
    expect(read).toEqual([{ asset: ETH, failed: true }])
  })

  it("still ends a request its caller drops", async () => {
    const caller = new AbortController()
    const asked = fetchWithin(60_000, silent)("https://prices.test", { signal: caller.signal })
    caller.abort(new Error("dropped"))
    await expect(asked).rejects.toThrow("dropped")
  })
})

describe("onceRead", () => {
  it("leaves a price unread while the assets fail, then reads it once they land", async () => {
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
    })
    let online = false
    const spotAssets = query<[], readonly SpotAsset[]>("assets", {
      load: async () => {
        if (!online) throw new Error("offline")
        return [ETH]
      },
    })()
    const prices = assetPrices(query, {
      price: async () => PRICE,
      dayChange: async () => 418,
      chart: async () => [],
    })
    const spot = spotPrices(query, onceRead(spotAssets), prices)
    const stop = spot.subscribe(() => {})
    await expect.poll(() => spotAssets.get().status).toBe("failed")
    expect(spot.get().status).toBe("pending")
    online = true
    await spotAssets.read()
    await expect.poll(() => spot.get()).toMatchObject({ value: [{ asset: ETH, ...PRICE }] })
    stop()
  })
})

describe("readInvest", () => {
  it("reads the assets again, with the prices and day moves that failed with them", async () => {
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
    })
    let online = false
    const spotAssets = query<[], readonly SpotAsset[]>("assets", {
      load: async () => {
        if (!online) throw new Error("offline")
        return [ETH]
      },
    })()
    const prices = assetPrices(query, {
      price: async () => PRICE,
      dayChange: async () => 418,
      chart: async () => [],
    })
    const reads = {
      spotAssets,
      spotPrices: spotPrices(query, spotAssets, prices),
      dayChanges: dayChanges(query, spotAssets, prices),
    }
    const states = () => Object.values(reads).map((entry) => entry.get().status)
    await Promise.allSettled(Object.values(reads).map((entry) => entry.read()))
    expect(states()).toEqual(["failed", "failed", "failed"])
    // A read that fails again settles too, so the app can offer Try again once more.
    await readInvest(reads)
    expect(spotAssets.get().status).toBe("failed")
    online = true
    await readInvest(reads)
    expect(spotAssets.get().status).toBe("ready")
    await expect.poll(states).toEqual(["ready", "ready", "ready"])
  })
})

describe("selectInvestView", () => {
  it("opens Invest for a listed asset, and holds it back until the first balance", () => {
    const view = (first: boolean) =>
      selectInvestView(line(), ready(new Map()), READ, first, ["eth"], WORDS, undefined, SETTLED)
    expect(view(false)).toMatchObject({ open: true, available: false })
    expect(view(true)).toMatchObject({ open: true, available: true })
    // Open on its listed asset, with the units still unread.
    expect(view(true).complete).toBe(false)
  })

  it("opens Invest for a delisted asset the account holds, and gives it no words", () => {
    const held = line({ units: 1n, delisted: true })
    const view = selectInvestView(held, ready(new Map()), READ, true, [], WORDS, undefined, SETTLED)
    expect(view.available).toBe(true)
    expect(view.lines[0]?.words).toBeUndefined()
    expect(view.lines[0]?.delisted).toBe(true)
  })

  it("shows the units held, their worth and total, the price and the day's move", () => {
    const units = 5n * 10n ** 16n
    const value = 100n * 10n ** 18n
    const worth = value.toString()
    const held = line({ units, price: PRICE, value })
    const view = (balances: typeof READ) =>
      selectInvestView(
        held,
        ready(new Map([["eth", 418]])),
        balances,
        true,
        ["eth"],
        WORDS,
        undefined,
        SETTLED,
      )
    const final = view(READ)
    expect(final.complete).toBe(true)
    expect(final.total).toEqual({ atomic: worth, decimals: 18, complete: true })
    expect(final.lines[0]).toMatchObject({
      id: "eth",
      symbol: "ETH",
      decimals: 18,
      worth: { atomic: worth, decimals: 18, complete: true },
      move: { direction: "up", percent: "4.18" },
    })
    expect(final.lines[0]?.words?.name).toBe("Ether")
    expect(final.lines[0]?.price).toBeDefined()
    expect(final.lines[0]?.unitsText).toBeDefined()
    // A balance this session has not read yet can still change.
    const provisional = view({ syncing: false, readTokens: new Set() })
    expect(provisional.total?.complete).toBe(false)
    expect(provisional.lines[0]?.worth?.complete).toBe(false)
    // While the sync runs, no units show and a zero is no worth at all, as on the web's row.
    const syncing = selectInvestView(
      line({ units: 0n, price: PRICE, value: 0n }),
      PENDING,
      { syncing: true, readTokens: new Set() },
      true,
      ["eth"],
      WORDS,
      undefined,
      SETTLED,
    )
    expect(syncing.lines[0]?.unitsText).toBeUndefined()
    expect(syncing.lines[0]?.worth).toBeUndefined()
  })

  it("shows held units whose price failed as not priced, with no worth, move or total", () => {
    const view = selectInvestView(
      line({ units: 1n, priceFailed: true }),
      ready(new Map([["eth", 418]])),
      READ,
      true,
      ["eth"],
      WORDS,
      undefined,
      SETTLED,
    )
    expect(view.total).toBeUndefined()
    expect(view.lines[0]).toMatchObject({ unpriced: true, priceFailed: true })
    expect(view.lines[0]?.worth).toBeUndefined()
    expect(view.lines[0]?.move).toBeUndefined()
  })

  it("routes Deposit, Withdraw and Add money's coin by what the account owes", () => {
    const tokens: Pick<DepositTokens, "options" | "offered"> = {
      options: [{ address: WETH, symbol: "WETH", decimals: 18, settlesIn: WETH, swapped: false }],
      offered: [],
    }
    const view = (held: InvestLine, read: typeof tokens | undefined, gate = SETTLED) =>
      selectInvestView(held, PENDING, READ, true, ["eth"], WORDS, read, gate).lines[0]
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
