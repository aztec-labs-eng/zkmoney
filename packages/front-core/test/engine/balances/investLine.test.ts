// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { OxideBridge } from "@obsidion/core/oxide"
import type { BalanceEntry } from "../../../src/engine/balances/balances"
import {
  investTotal,
  selectInvestLine,
  spotPrices,
  tradingAssets,
  type SpotAsset,
  type SpotPriceRead,
} from "../../../src/engine/balances/investLine"
import { assetPrices, type AssetPriceReads } from "../../../src/engine/prices/assetPrices"
import { createPace } from "@obsidion/core/cadence"
import { queries, type QueryState } from "../../../src/engine/runtime/query"
import type { MovePhase, MoveRecord } from "../../../src/engine/moves/moveTransition"
import type { RecordSet } from "../../../src/engine/store/persistentStore"
import { memoryStore } from "../../../src/engine/store/store"

const SCOPE = "sandbox:0xaccount"
const E18 = 10n ** 18n
/** $2,000 and $60,000, at 8 decimals. */
const ETH_USD = 2_000_00000000n
const BTC_USD = 60_000_00000000n

const asset = (id: string, l2Token: string, decimals: number): SpotAsset => ({
  id,
  kind: "spot",
  l2Token,
  held: { underlying: `0x${l2Token.slice(2).repeat(20)}`, l2Token } as OxideBridge,
  price: { kind: "defillama", coin: `ethereum:${id}` },
  decimals,
  txAmountCap: 3n * 10n ** BigInt(decimals),
})
const ETH = asset("eth", "0xe1", 18)
const BTC = asset("btc", "0xb2", 8)

const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const pending = { status: "pending", refreshing: true } as const
const priced = (asset: SpotAsset, usd: bigint): SpotPriceRead => ({ asset, usd, at: 100 })

const balances = (...held: [token: string, atomic: bigint][]) =>
  ({
    records: held.map(([token, atomic]) => ({ scope: SCOPE, token, atomic })),
    loaded: true,
    failed: false,
  } as RecordSet<BalanceEntry>)

describe("selectInvestLine", () => {
  it("values each listed asset's units at its price, in the profile's order", () => {
    const line = selectInvestLine(
      ["btc", "eth"],
      ready([ETH, BTC]),
      ready([priced(ETH, ETH_USD), priced(BTC, BTC_USD)]),
      balances(["0xe1", E18 / 2n], ["0xb2", 25_000_000n]),
      SCOPE,
    )

    expect(line.hydrated).toBe(true)
    expect(line.lines).toEqual([
      {
        asset: BTC,
        units: 25_000_000n,
        price: { usd: BTC_USD, at: 100 },
        value: 15_000n * E18,
      },
      {
        asset: ETH,
        units: E18 / 2n,
        price: { usd: ETH_USD, at: 100 },
        value: 1_000n * E18,
      },
    ])
  })

  it("keeps an asset the profile stops listing while the account holds it, marked delisted", () => {
    const lines = (...held: [token: string, atomic: bigint][]) =>
      selectInvestLine(["eth"], ready([BTC, ETH]), pending, balances(...held), SCOPE)

    expect(lines(["0xe1", 0n], ["0xb2", 1n]).lines).toEqual([
      { asset: ETH, units: 0n },
      { asset: BTC, units: 1n, delisted: true },
    ])
    expect(lines(["0xe1", 0n], ["0xb2", 0n]).lines).toEqual([{ asset: ETH, units: 0n }])
    // An unlisted asset's unread units never hold the listed lines back.
    expect(lines(["0xe1", 0n])).toMatchObject({ lines: [{ asset: ETH }], hydrated: true })
  })

  it("tells when each asset's units were read, by asset id", () => {
    const read = {
      records: [
        { scope: SCOPE, token: "0xe1", atomic: E18, readAt: 4_000 },
        { scope: SCOPE, token: "0xb2", atomic: 0n },
      ],
      loaded: true,
      failed: false,
    } as RecordSet<BalanceEntry>
    const line = selectInvestLine(["eth", "btc"], ready([ETH, BTC]), pending, read, SCOPE)

    expect(line.unitsReadAt).toEqual(new Map([["eth", 4_000]]))
    expect(selectInvestLine(["eth"], ready([ETH]), pending, read, undefined).unitsReadAt).toEqual(
      new Map(),
    )
  })

  it("keeps a delisted asset the account sold all of while its order still runs", () => {
    const lines = (trading: ReadonlySet<string>) =>
      selectInvestLine(
        ["eth"],
        ready([BTC, ETH]),
        pending,
        balances(["0xe1", 0n], ["0xb2", 0n]),
        SCOPE,
        trading,
      ).lines

    expect(lines(new Set(["btc"]))).toEqual([
      { asset: ETH, units: 0n },
      { asset: BTC, units: 0n, delisted: true },
    ])
    expect(lines(new Set())).toEqual([{ asset: ETH, units: 0n }])
  })

  it("gives units no value while their price is unread or its read failed, and marks the failure", () => {
    const held = balances(["0xe1", E18])
    const unread = selectInvestLine(["eth"], ready([ETH]), pending, held, SCOPE)
    const failed = selectInvestLine(
      ["eth"],
      ready([ETH]),
      ready([{ asset: ETH, failed: true }]),
      held,
      SCOPE,
    )

    expect(unread.lines).toEqual([{ asset: ETH, units: E18 }])
    expect(failed.lines).toEqual([{ asset: ETH, units: E18, priceFailed: true }])
  })

  it("is not hydrated until the assets and every asset's units are read", () => {
    const hydrated = (assets: QueryState<readonly SpotAsset[]>, scope: string | undefined) =>
      selectInvestLine(["eth"], assets, pending, balances(["0xe1", 0n]), scope).hydrated

    expect(hydrated(pending, SCOPE)).toBe(false)
    expect(hydrated(ready([ETH]), undefined)).toBe(false)
    expect(hydrated(ready([ETH]), SCOPE)).toBe(true)
  })

  it("reports a failed read of the assets, never an account with none", () => {
    const failed = { status: "failed", refreshing: false, error: new Error("rpc") } as const
    const line = selectInvestLine(["eth"], failed, pending, balances(), SCOPE)

    expect(line).toEqual({
      lines: [],
      hydrated: false,
      failed: true,
      unitsReadAt: new Map(),
      arriving: 0n,
    })
  })
})

describe("investTotal", () => {
  const line = (units: bigint, value?: bigint) => ({
    asset: ETH,
    units,
    ...(value === undefined ? {} : { value }),
  })

  it.each([
    ["adds each asset's value", [line(1n, 5n), line(2n, 7n)], true, 12n],
    ["counts an unpriced asset the account holds none of as nothing", [line(0n)], true, 0n],
    ["is unknown while units are unpriced", [line(1n, 5n), line(2n)], true, undefined],
    ["is unknown until the lines are hydrated", [line(1n, 5n)], false, undefined],
  ])("%s", (_name, lines, hydrated, total) => {
    expect(investTotal({ lines, hydrated, failed: false })).toBe(total)
  })
})

describe("spotPrices", () => {
  it("reads each asset's price on its own, so one failed read fails only its asset", async () => {
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
    })
    const reads: AssetPriceReads = {
      price: (coin) =>
        coin === ETH.price.coin
          ? Promise.resolve({ usd: ETH_USD, at: 100 })
          : Promise.reject(new Error("no price")),
      dayChange: () => Promise.resolve(0),
      chart: () => Promise.resolve([]),
    }
    const assets = query<[], readonly SpotAsset[]>("assets", { load: async () => [ETH, BTC] })()

    const read = await spotPrices(query, assets, assetPrices(query, reads)).read()

    expect(read).toEqual([
      { asset: ETH, usd: ETH_USD, at: 100 },
      { asset: BTC, failed: true },
    ])
  })
})

describe("tradingAssets", () => {
  const order = (holdingId: string, phase: MovePhase, trade = true) =>
    ({ holdingId, phase, ...(trade ? { trade: true } : {}) } as MoveRecord)

  it("names each asset with an order that has not landed or ended, and no Savings move", () => {
    const moves = [
      order("btc", "burned"),
      order("eth", "depositSeen"),
      order("sol", "claimed"),
      order("doge", "failed"),
      order("fea-sky", "burned", false),
    ]

    expect(tradingAssets(moves)).toEqual(new Set(["btc", "eth"]))
  })
})
