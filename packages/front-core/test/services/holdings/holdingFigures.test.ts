import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { openMoves } from "../../../src/core/services/moves/openMoves"
import {
  holdingYields,
  moveQuoteFigures,
  selectSpotValues,
  selectYieldValues,
} from "../../../src/core/services/holdings/holdingFigures"
import type { HoldingFigure } from "../../../src/core/services/holdings/holdingFigures"
import { holdingCatalog, selectHoldings } from "../../../src/engine/holdings"
import { later } from "../../engine/taskTable"
import { DAI_PORTAL, DEPLOYMENT, harness, LISTINGS, PSM_PORTAL, VAULT } from "../moves/fixtures"
import {
  ETH_YIELD_DEPLOYMENT,
  ETH_YIELD_LISTING,
  WETH_DEPLOYMENT,
  WETH_LISTING,
} from "../moves/fixtures"
import type { Harness } from "../moves/fixtures"

const open = (h: Harness, listings = LISTINGS, yields?: () => Promise<number | undefined>) =>
  openMoves({
    ...h.deps,
    wallet: later<unknown>("wallet").resource,
    listings: listings.map((l) => ({ ...l, yield: { kind: "sharePrice" as const } })),
    deployment: DEPLOYMENT,
    pinned: { portal: DAI_PORTAL },
    ...(yields ? { yields } : {}),
  })

describe("openMoves figures", () => {
  it("reads each ready holding's share price and rate; a failed rate leaves it out", async () => {
    const h = harness()
    const service = open(h, LISTINGS, async () => 0.05)
    await service.readFigures()
    expect(service.figures.get()).toEqual({
      "fea-vault-mock": {
        sharePrice: 2n * 10n ** 18n,
        shareDecimals: 18,
        asset: { symbol: "DAI", decimals: 18 },
        base: { symbol: "DAI", decimals: 18 },
        usdPerAsset: 10n ** 18n,
        apy: 0.05,
        readAt: 1_000,
      },
    })
    const failing = open(h, LISTINGS, () => Promise.reject(new Error("no archive")))
    await failing.readFigures()
    expect(failing.figures.get()["fea-vault-mock"]?.apy).toBeUndefined()
  })

  it("keeps a figure through a failed read, and rejects so the task backs off", async () => {
    const h = harness()
    const service = open(h)
    await service.readFigures()
    const kept = service.figures.get()
    const down = new Error("down")
    h.deps.routes.assetsOf = () => Promise.reject(down)
    await expect(service.readFigures()).rejects.toBe(down)
    expect(service.figures.get()).toEqual(kept)
  })

  it("lists a deployment holding the profile leaves out as exit-only", async () => {
    const h = harness()
    const service = open(h, [LISTINGS[1]!])
    const mock = service.list().find((p) => p.featureId === "fea-vault-mock")
    expect(mock).toMatchObject({ exitOnly: true, availability: "ready" })
    await expect(service.add("fea-vault-mock", 10n)).rejects.toMatchObject({
      code: "holding.exitOnly",
    })
    expect((await service.withdraw("fea-vault-mock", 10n)).direction).toBe("out")
  })
})

const figure = (over: Partial<HoldingFigure> = {}): HoldingFigure => ({
  sharePrice: 2n * 10n ** 6n,
  shareDecimals: 18,
  asset: { symbol: "USDC", decimals: 6 },
  base: { symbol: "DAI", decimals: 18 },
  usdPerAsset: 10n ** 18n,
  readAt: 1,
  ...over,
})

const entry = (token: string, atomic: bigint) => ({ scope: "s", token, atomic, readAt: 5 })

describe("selectYieldValues", () => {
  const catalog = holdingCatalog(DEPLOYMENT, { portal: DAI_PORTAL }, LISTINGS.slice(0, 2))
  const registry = selectHoldings(catalog, "yield", () => false)
  const [mock, psm] = registry.holdings
  const balances = {
    hydrated: true,
    entries: [entry(mock!.held.l2Token, 3n * 10n ** 18n), entry(psm!.held.l2Token, 0n)],
  }

  it("values each holding's shares in its asset and totals them in dollars", () => {
    const figures = {
      [mock!.featureId]: figure({ apy: 0.04 }),
      [psm!.featureId]: figure({ asset: { symbol: "DAI", decimals: 18 }, apy: 0.1 }),
    }
    const held = selectYieldValues(registry, balances, "s", figures)
    expect(held.holdings.map((p) => [p.featureId, p.assets, p.usd])).toEqual([
      ["fea-vault-mock", 6n * 10n ** 6n, 6n * 10n ** 18n],
      ["fea-vault-psm", 0n, 0n],
    ])
    expect(held).toMatchObject({ hydrated: true, total: 6n * 10n ** 18n, apy: 0.04 })
  })

  it("is not hydrated while a holding's balance or figure is unread", () => {
    const held = selectYieldValues(registry, balances, "s", {
      [mock!.featureId]: figure(),
    })
    expect(held.hydrated).toBe(false)
    expect(held.total).toBeUndefined()
  })

  it("counts a holding on a spot base in the base's symbol, at the base's price", () => {
    const listings = [{ ...WETH_LISTING, symbol: "ETH" }, ETH_YIELD_LISTING]
    const catalog = holdingCatalog(ETH_YIELD_DEPLOYMENT, { portal: DAI_PORTAL }, listings)
    const onEth = selectHoldings(catalog, "yield", () => false)
    const staked = figure({
      sharePrice: 2n * 10n ** 18n,
      asset: { symbol: "WETH", decimals: 18 },
      base: { symbol: "WETH", decimals: 18 },
      usdPerAsset: 2_000n * 10n ** 18n,
    })
    const held = onEth.holdings[0]!.held.l2Token
    const values = selectYieldValues(
      onEth,
      { hydrated: true, entries: [entry(held, 10n ** 16n)] },
      "s",
      { "fea-vault-eth": staked },
    )
    expect(values.holdings).toMatchObject([
      {
        featureId: "fea-vault-eth",
        baseHolding: "fea-token-weth",
        symbol: "ETH",
        assets: 2n * 10n ** 16n,
        usd: 40n * 10n ** 18n,
      },
    ])
  })
})

describe("selectSpotValues", () => {
  it("values a spot holding at its price, shown in its profile symbol", () => {
    const listing = { ...WETH_LISTING, symbol: "ETH" }
    const catalog = holdingCatalog(WETH_DEPLOYMENT, { portal: DAI_PORTAL }, [listing])
    const registry = selectHoldings(catalog, "spot", () => false)
    const eth = figure({
      sharePrice: 10n ** 18n,
      asset: { symbol: "WETH", decimals: 18 },
      usdPerAsset: 2_000n * 10n ** 18n,
    })
    const held = registry.holdings[0]!.held.l2Token
    const balances = { hydrated: true, entries: [entry(held, 10n ** 16n)] }
    const values = selectSpotValues(registry, balances, "s", { "fea-token-weth": eth })
    expect(values.map((p) => [p.featureId, p.symbol, p.usd])).toEqual([
      ["fea-token-weth", "ETH", 20n * 10n ** 18n],
    ])
  })
})

describe("holdingYields", () => {
  const unit = 10n ** 18n
  const l1 = (prices: Record<string, bigint>, head = 1_000_000n) => ({
    getBlockNumber: async () => head,
    readContract: async (args: { blockNumber?: bigint }) =>
      prices[args.blockNumber === undefined ? "now" : "then"]!,
  })

  it("compounds the share price's growth over the last week into a year", async () => {
    const yields = holdingYields(l1({ now: 1_001_000n, then: 1_000_000n }) as never)
    const apy = await yields({ kind: "sharePrice" }, VAULT as Address, unit)
    expect(apy).toBeCloseTo(1.001 ** (365.25 / 7) - 1, 6)
  })

  it("has no rate for a price that did not grow, or a chain younger than a week", async () => {
    const flat = holdingYields(l1({ now: 5n, then: 5n }) as never)
    expect(await flat({ kind: "sharePrice" }, VAULT as Address, unit)).toBeUndefined()
    const young = holdingYields(l1({ now: 6n, then: 5n }, 10n) as never)
    expect(await young({ kind: "sharePrice" }, VAULT as Address, unit)).toBeUndefined()
  })

  it("reads Sky's savings rate from the vault", async () => {
    const ssr = 1_000_000_001_547_125_957_863_212_448n
    const yields = holdingYields({ getBlockNumber: async () => 0n, readContract: async () => ssr })
    expect(await yields({ kind: "sky-ssr" }, PSM_PORTAL as Address, unit)).toBeGreaterThan(0.04)
  })
})

describe("moveQuoteFigures", () => {
  const usdc = figure({ sharePrice: 1_100_000n })
  const quote = { expectedOut: 0n, conversionFee: 0n }

  it("prices a move in at the shares it buys, in the asset's decimals", () => {
    const into = { ...quote, direction: "in" as const, amount: 10n * 10n ** 18n }
    const figures = moveQuoteFigures({ ...into, expectedOut: 9n * 10n ** 18n }, usdc)
    expect(figures).toMatchObject({ value: 10n * 10n ** 18n, net: 99n * 10n ** 17n })
    expect(figures.fee).toBe(10n ** 17n)
  })

  it("prices a move in from a spot base at the asset's price", () => {
    const eth = figure({ sharePrice: 10n ** 18n, asset: { symbol: "WETH", decimals: 18 } })
    const priced = { ...eth, usdPerAsset: 2_000n * 10n ** 18n }
    const into = { ...quote, direction: "in" as const, amount: 10n ** 18n, expectedOut: 10n ** 18n }
    expect(moveQuoteFigures(into, priced)).toMatchObject({
      value: 2_000n * 10n ** 18n,
      net: 2_000n * 10n ** 18n,
      fee: 0n,
    })
  })

  it("prices a move in at the base's own decimals", () => {
    const onUsdc = figure({ base: { symbol: "USDC", decimals: 6 } })
    const into = { ...quote, direction: "in" as const, amount: 10_000_000n }
    expect(moveQuoteFigures(into, onUsdc).value).toBe(10n * 10n ** 18n)
  })

  it("prices a move out at the asset the vault pays, less the conversion", () => {
    const out = { direction: "out" as const, amount: 10n ** 18n, expectedOut: 1_050_000n }
    const figures = moveQuoteFigures({ ...out, conversionFee: 50_000n }, usdc)
    expect(figures).toMatchObject({ value: 11n * 10n ** 17n, net: 10n ** 18n, fee: 10n ** 17n })
  })
})
