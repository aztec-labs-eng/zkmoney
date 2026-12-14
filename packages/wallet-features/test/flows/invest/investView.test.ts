// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { AssetPrice, QueryState, SpotAsset } from "@obsidion/front-core/headless"
import {
  assetUnitOf,
  assetUnits,
  dayMove,
  selectAssetUnits,
  selectAssetLimits,
  selectChartView,
  selectPriceView,
} from "../../../src/flows/invest/investView"

const E18 = 10n ** 18n
/** $1,729.25 at 8 decimals. */
const PRICE: AssetPrice = { usd: 172_925_000_000n, at: 100 }

const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const pending = { status: "pending", refreshing: true } as const
const failed = { status: "failed", error: new Error("down"), refreshing: false } as const

describe("assetUnits", () => {
  it.each([
    [0n, "0 ETH"],
    [E18 / 2n, "0.5 ETH"],
    [42_139_999_999_999_999n, "0.04213 ETH"],
    [3n * E18, "3 ETH"],
    [9_999_999_999_999n, "<0.00001 ETH"],
  ])("shows %s base units floored to the coin's decimals, never as none", (units, text) => {
    expect(assetUnits(units, 18, "ETH")).toBe(text)
  })
})

describe("dayMove", () => {
  it.each([
    // $1,804.68 a day ago, down 4.18%.
    [-418, { direction: "down", usd: "$75.43", percent: "4.18" }],
    [250, { direction: "up", usd: "$42.17", percent: "2.50" }],
    [7, { direction: "up", usd: "$1.20", percent: "0.07" }],
    [0, { direction: "flat", usd: "$0.00", percent: "0.00" }],
  ] as const)("reads a change of %s hundredths of a percent as dollars moved", (change, move) => {
    expect(dayMove(PRICE, change)).toEqual(move)
  })
})

describe("selectPriceView", () => {
  it("shows the price once read, and its move once the change is read too", () => {
    expect(selectPriceView(ready(PRICE), ready(-418))).toEqual({
      price: "$1,729.25",
      move: { direction: "down", usd: "$75.43", percent: "4.18" },
      failed: false,
    })
    expect(selectPriceView(ready(PRICE), failed)).toEqual({ price: "$1,729.25", failed: false })
  })

  it("shows no price of zero: an unread price is absent and a failed one says so", () => {
    expect(selectPriceView(pending, ready(-418))).toEqual({ failed: false })
    expect(selectPriceView(failed, ready(-418))).toEqual({ failed: true })
  })
})

describe("selectChartView", () => {
  const points = (...usd: bigint[]) => ready(usd.map((value, at) => ({ usd: value, at })))

  it("reads the chart's direction from its first and last price", () => {
    const cases = [
      [[1n, 5n, 3n], "up"],
      [[5n, 9n, 3n], "down"],
      [[4n, 9n, 4n], "flat"],
    ] as const
    for (const [prices, direction] of cases) {
      expect(selectChartView(points(...prices))).toEqual({ prices, direction })
    }
  })

  it("is absent until read, and failed when its read failed", () => {
    expect(selectChartView(pending)).toBeUndefined()
    expect(selectChartView(failed)).toBe("failed")
  })
})

describe("selectAssetUnits", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  const held = (id: string, underlying: string) => ({ id, held: { underlying } } as SpotAsset)

  it("names the symbol funds on an asset's token count in, whatever the token's case", () => {
    const units = selectAssetUnits(
      ready([held("eth", WETH), held("unworded", `0x${"22".repeat(20)}`)]),
      { eth: { symbol: "ETH" } },
    )

    expect(assetUnitOf(units, WETH.toLowerCase())).toBe("ETH")
    expect(assetUnitOf(units, `0x${"22".repeat(20)}`)).toBeUndefined()
    expect(assetUnitOf(units, undefined)).toBeUndefined()
  })

  it.each([pending, failed])("names none until the assets are read", (assets) => {
    expect(selectAssetUnits(assets, { eth: { symbol: "ETH" } })).toBeUndefined()
  })
})

describe("selectAssetLimits", () => {
  const asset = (id: string): SpotAsset =>
    ({ id, decimals: 18, txAmountCap: 3n * E18 } as SpotAsset)

  it("states each listed asset's portal cap in the asset's units", () => {
    const lines = [
      { asset: asset("eth"), exitOnly: false },
      { asset: asset("old"), exitOnly: true },
      { asset: asset("unworded"), exitOnly: false },
    ]

    expect(
      selectAssetLimits({ lines }, { eth: { symbol: "ETH" }, old: { symbol: "OLD" } }),
    ).toEqual([{ symbol: "ETH", deposit: assetUnits(3n * E18, 18, "ETH") }])
  })
})
