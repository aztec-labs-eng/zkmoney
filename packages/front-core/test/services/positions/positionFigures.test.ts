import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { openPositions } from "../../../src/core/services/positions/openPositions"
import {
  positionQuoteFigures,
  positionYields,
  selectPositionHoldings,
} from "../../../src/core/services/positions/positionFigures"
import type { PositionFigure } from "../../../src/core/services/positions/positionFigures"
import { positionCatalog, selectPositions } from "../../../src/engine/positions"
import { later } from "../../engine/taskTable"
import { DAI_PORTAL, DEPLOYMENT, harness, LISTINGS, PSM_PORTAL, VAULT } from "./fixtures"
import type { Harness } from "./fixtures"

const open = (h: Harness, listings = LISTINGS, yields?: () => Promise<number | undefined>) =>
  openPositions({
    ...h.deps,
    wallet: later<unknown>("wallet").resource,
    listings: listings.map((l) => ({ ...l, yield: { kind: "sharePrice" as const } })),
    deployment: DEPLOYMENT,
    pinned: { portal: DAI_PORTAL },
    ...(yields ? { yields } : {}),
  })

describe("openPositions figures", () => {
  it("reads each ready position's share price and rate; a failed rate leaves it out", async () => {
    const h = harness()
    const positions = open(h, LISTINGS, async () => 0.05)
    await positions.readFigures()
    expect(positions.figures.get()).toEqual({
      "fea-vault-mock": {
        sharePrice: 2n * 10n ** 18n,
        shareDecimals: 18,
        asset: { symbol: "DAI", decimals: 18 },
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
    const positions = open(h)
    await positions.readFigures()
    const kept = positions.figures.get()
    const down = new Error("down")
    h.deps.routes.assetsOf = () => Promise.reject(down)
    await expect(positions.readFigures()).rejects.toBe(down)
    expect(positions.figures.get()).toEqual(kept)
  })

  it("lists a deployment position the profile leaves out as exit-only", async () => {
    const h = harness()
    const positions = open(h, [LISTINGS[1]!])
    const mock = positions.list().find((p) => p.featureId === "fea-vault-mock")
    expect(mock).toMatchObject({ exitOnly: true, availability: "ready" })
    await expect(positions.add("fea-vault-mock", 10n)).rejects.toMatchObject({
      code: "position.exitOnly",
    })
    expect((await positions.withdraw("fea-vault-mock", 10n)).direction).toBe("out")
  })
})

const figure = (over: Partial<PositionFigure> = {}): PositionFigure => ({
  sharePrice: 2n * 10n ** 6n,
  shareDecimals: 18,
  asset: { symbol: "USDC", decimals: 6 },
  usdPerAsset: 10n ** 18n,
  readAt: 1,
  ...over,
})

describe("selectPositionHoldings", () => {
  const catalog = positionCatalog(DEPLOYMENT, { portal: DAI_PORTAL }, LISTINGS.slice(0, 2))
  const registry = selectPositions(catalog, () => false)
  const [mock, psm] = registry.positions
  const entry = (token: string, atomic: bigint) => ({ scope: "s", token, atomic, readAt: 5 })
  const balances = {
    hydrated: true,
    entries: [entry(mock!.position.l2Token, 3n * 10n ** 18n), entry(psm!.position.l2Token, 0n)],
  }

  it("values each position's shares in its asset and totals them in dollars", () => {
    const figures = {
      [mock!.featureId]: figure({ apy: 0.04 }),
      [psm!.featureId]: figure({ asset: { symbol: "DAI", decimals: 18 }, apy: 0.1 }),
    }
    const held = selectPositionHoldings(registry, balances, "s", figures)
    expect(held.positions.map((p) => [p.featureId, p.assets, p.usd])).toEqual([
      ["fea-vault-mock", 6n * 10n ** 6n, 6n * 10n ** 18n],
      ["fea-vault-psm", 0n, 0n],
    ])
    expect(held).toMatchObject({ hydrated: true, total: 6n * 10n ** 18n, apy: 0.04 })
  })

  it("lists a token position apart, valued at its price and shown in its profile symbol", () => {
    const display = { ...psm!.display!, symbol: "ETH" }
    const position = { ...psm!.position, l2Token: `0x${"e7".repeat(32)}` }
    const token = { ...psm!, featureId: "fea-token-eth", kind: "token" as const, display, position }
    const withToken = { ...registry, positions: [...registry.positions, token] }
    const eth = figure({
      sharePrice: 10n ** 18n,
      asset: { symbol: "WETH", decimals: 18 },
      usdPerAsset: 2_000n * 10n ** 18n,
    })
    const figures = {
      [mock!.featureId]: figure(),
      [psm!.featureId]: figure(),
      [token.featureId]: eth,
    }
    const withEth = {
      ...balances,
      entries: [...balances.entries, entry(position.l2Token, 10n ** 16n)],
    }
    const held = selectPositionHoldings(withToken, withEth, "s", figures)
    expect(held.positions.map((p) => p.featureId)).toEqual(["fea-vault-mock", "fea-vault-psm"])
    expect(held.total).toBe(6n * 10n ** 18n)
    expect(held.tokens.map((p) => [p.featureId, p.symbol, p.usd])).toEqual([
      ["fea-token-eth", "ETH", 20n * 10n ** 18n],
    ])
  })

  it("is not hydrated while a position's balance or figure is unread", () => {
    const held = selectPositionHoldings(registry, balances, "s", {
      [mock!.featureId]: figure(),
    })
    expect(held.hydrated).toBe(false)
    expect(held.total).toBeUndefined()
  })
})

describe("positionYields", () => {
  const unit = 10n ** 18n
  const l1 = (prices: Record<string, bigint>, head = 1_000_000n) => ({
    getBlockNumber: async () => head,
    readContract: async (args: { blockNumber?: bigint }) =>
      prices[args.blockNumber === undefined ? "now" : "then"]!,
  })

  it("compounds the share price's growth over the last week into a year", async () => {
    const yields = positionYields(l1({ now: 1_001_000n, then: 1_000_000n }) as never)
    const apy = await yields({ kind: "sharePrice" }, VAULT as Address, unit)
    expect(apy).toBeCloseTo(1.001 ** (365.25 / 7) - 1, 6)
  })

  it("has no rate for a price that did not grow, or a chain younger than a week", async () => {
    const flat = positionYields(l1({ now: 5n, then: 5n }) as never)
    expect(await flat({ kind: "sharePrice" }, VAULT as Address, unit)).toBeUndefined()
    const young = positionYields(l1({ now: 6n, then: 5n }, 10n) as never)
    expect(await young({ kind: "sharePrice" }, VAULT as Address, unit)).toBeUndefined()
  })

  it("reads Sky's savings rate from the vault", async () => {
    const ssr = 1_000_000_001_547_125_957_863_212_448n
    const yields = positionYields({ getBlockNumber: async () => 0n, readContract: async () => ssr })
    expect(await yields({ kind: "sky-ssr" }, PSM_PORTAL as Address, unit)).toBeGreaterThan(0.04)
  })
})

describe("positionQuoteFigures", () => {
  const usdc = figure({ sharePrice: 1_100_000n })
  const quote = { expectedOut: 0n, conversionFee: 0n }

  it("prices a move in at the shares it buys, in the asset's decimals", () => {
    const into = { ...quote, direction: "in" as const, amount: 10n * 10n ** 18n }
    const figures = positionQuoteFigures({ ...into, expectedOut: 9n * 10n ** 18n }, usdc, 18)
    expect(figures).toMatchObject({ value: 10n * 10n ** 18n, net: 99n * 10n ** 17n })
    expect(figures.fee).toBe(10n ** 17n)
  })

  it("prices a move out at the asset the vault pays, less the conversion", () => {
    const out = { direction: "out" as const, amount: 10n ** 18n, expectedOut: 1_050_000n }
    const figures = positionQuoteFigures({ ...out, conversionFee: 50_000n }, usdc, 18)
    expect(figures).toMatchObject({ value: 11n * 10n ** 17n, net: 10n ** 18n, fee: 10n ** 17n })
  })
})
