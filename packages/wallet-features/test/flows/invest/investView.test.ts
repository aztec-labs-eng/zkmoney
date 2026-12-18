// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { AssetPrice, QueryState } from "@obsidion/front-core/headless"
import {
  compactFigure,
  dayMove,
  chartPointView,
  lineFigure,
  priceUsd,
  selectChartView,
  selectMarketView,
  selectDayMove,
  selectPriceView,
  selectRangeMove,
  tradeEquivalent,
  unitsUsd,
  usdUnits,
  worthMove,
} from "../../../src/flows/invest/investView"
import { assetFigure } from "../../../src/format"
import { formatDateLabel, formatTimeLabel } from "../../../src/dateLabels"

/** $1,729.25 at 8 decimals. */
const PRICE: AssetPrice = { usd: 172_925_000_000n, at: 100 }

const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const pending = { status: "pending", refreshing: true } as const
const failed = { status: "failed", error: new Error("down"), refreshing: false } as const

describe("compactFigure", () => {
  it.each([
    [21_191_234_567_890n, "211.91B"],
    [12_224_000_000n, "122.24M"],
    [1_000_000_000_000_00n, "1.00T"],
    [123_456n, "1.23K"],
    [99_999_999_999n, "999.99M"],
    [95_025n, "950.25"],
  ])("shows %s hundredths in its largest magnitude, truncated", (figure, shown) => {
    expect(compactFigure(figure)).toBe(shown)
  })
})

describe("selectMarketView", () => {
  it("shows the market figures in dollars and the supply in the asset's symbol, once read", () => {
    const view = selectMarketView(
      ready({
        marketCapUsd: 21_191_234_567_890n,
        volume24hUsd: 1_310_456_789_010n,
        fullyDilutedUsd: 21_191_234_567_900n,
        totalSupply: 12_224_000_000n,
      }),
      "ETH",
    )
    expect(view).toMatchObject({
      marketCap: "$211.91B",
      volume24h: "$13.10B",
      fullyDiluted: "$211.91B",
    })
    expect(view?.totalSupply.split(/\s/)).toEqual(["122.24M", "ETH"])
    expect(selectMarketView(pending, "ETH")).toBeUndefined()
    expect(selectMarketView(failed, "ETH")).toBeUndefined()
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

describe("unitsUsd", () => {
  const E13 = 10n ** 13n

  it.each([
    // The 0.00007 ETH protocol fee at $1,729.25.
    [7n * E13, "$0.12"],
    [50_000n * E13, "$864.62"],
  ])("prices %s wei at the asset's price", (units, usd) => {
    expect(unitsUsd(units, 18, PRICE)).toBe(usd)
  })

  it("names no worth while the price is unread", () => {
    expect(unitsUsd(7n * E13, 18, undefined)).toBeUndefined()
  })
})

describe("tradeEquivalent", () => {
  const ETH = { decimals: 18, symbol: "ETH" }

  it.each([
    ["buy", 100n * 10n ** 18n, assetFigure(57_828_538_383_692_352n, 18, "ETH")],
    ["sell", 50_000n * 10n ** 13n, "$864.62"],
  ] as const)("gives what a %s's typed amount comes to", (side, amount, equivalent) => {
    expect(tradeEquivalent(side, amount, ETH, PRICE)).toBe(equivalent)
  })

  it("names nothing while the amount or the price is unread", () => {
    expect(tradeEquivalent("buy", undefined, ETH, PRICE)).toBeUndefined()
    expect(tradeEquivalent("buy", 10n ** 18n, ETH, undefined)).toBeUndefined()
    expect(tradeEquivalent("sell", 10n ** 18n, ETH, undefined)).toBeUndefined()
  })
})

describe("usdUnits", () => {
  it.each([
    // $100 at $1,729.25 buys 0.0578 ETH, rounded down to the wei.
    [100n * 10n ** 18n, 18, 57_828_538_383_692_352n],
  ])("converts %s dollars into the asset's units", (usd, decimals, units) => {
    expect(usdUnits(usd, decimals, PRICE)).toBe(units)
  })

  it("names no amount while the price is unread or zero", () => {
    expect(usdUnits(10n ** 18n, 18, undefined)).toBeUndefined()
    expect(usdUnits(10n ** 18n, 18, { usd: 0n })).toBeUndefined()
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
      expect(selectChartView(points(...prices))).toEqual({ prices, at: [0, 1, 2], direction })
    }
  })

  it("names a pointed-at price and when it was priced, with the time on a timeframe of hours", () => {
    const chart = {
      prices: [172925000000n],
      at: [new Date(2026, 11, 12, 9, 4, 50).getTime() / 1000],
      direction: "flat",
    } as const
    const today = new Date(2026, 11, 14, 12).getTime()
    // Priced at 09:04:50, shown at the nearest 5 minutes.
    const shown = new Date(2026, 11, 12, 9, 5).getTime()
    const hourly = chartPointView(chart, 0, "1D", today)
    expect(hourly?.price).toBe(priceUsd(chart.prices[0]))
    expect(hourly?.when).toContain(formatDateLabel(shown, today))
    expect(hourly?.when).toContain(formatTimeLabel(shown))
    const daily = chartPointView(chart, 0, "1Y", today)?.when
    expect(daily).toContain(String(2026))
    expect(daily).not.toContain(":")
    expect(chartPointView(chart, 1, "1D", today)).toBeUndefined()
  })

  it("is absent until read, and failed when its read failed", () => {
    expect(selectChartView(pending)).toBeUndefined()
    expect(selectChartView(failed)).toBe("failed")
  })
})

describe("day moves of what is held", () => {
  /** $1,712.40 at 18 decimals. */
  const WORTH = 1_712_400_000_000_000_000_000n

  it("moves a holding's worth by its asset's change", () => {
    expect(worthMove(WORTH, 121)).toEqual({ direction: "up", usd: "$20.47", percent: "1.21" })
    expect(worthMove(WORTH, -121).direction).toBe("down")
  })

  it.each<[string, { value?: bigint }[], QueryState<number>[], unknown]>([
    [
      "one asset, by its own change",
      [{ value: WORTH }],
      [ready(121)],
      { direction: "up", percent: "1.21" },
    ],
    [
      "several assets, by their worth a day ago",
      [{ value: WORTH }, { value: WORTH }],
      [ready(1_000), ready(-1_000)],
      { direction: "down", percent: "0.99" },
    ],
    ["an asset worth nothing, which needs no change", [{ value: 0n }], [pending], undefined],
    ["a change still unread", [{ value: WORTH }], [pending], undefined],
  ])("%s", (_, lines, changes, move) => {
    expect(selectDayMove(lines, changes)).toEqual(move)
  })
})

describe("lineFigure", () => {
  const read = { syncing: false, readThisSession: true }
  const syncing = { syncing: true, readThisSession: true }
  const cached = { syncing: false, readThisSession: false }
  const held = { units: 10n ** 18n, value: 5n }
  it.each([
    ["hidden", held, true, read, { kind: "hidden" }],
    ["its worth, final", held, false, read, { kind: "worth", usd: 5n, final: true }],
    ["its worth while syncing, not final", held, false, syncing, { kind: "worth", final: false }],
    ["a cached worth, not final", held, false, cached, { kind: "worth", final: false }],
    ["nothing worth while none is held", { units: 0n }, false, read, { kind: "worth", usd: 0n }],
    [
      "unpriced once the price failed",
      { units: 10n ** 18n, priceFailed: true },
      false,
      read,
      { kind: "unpriced" },
    ],
  ] as const)("shows %s", (_, line, hidden, sync, expected) => {
    expect(lineFigure(line, hidden, sync)).toMatchObject(expected)
  })

  it.each([
    ["none is found yet in the sync", { units: 0n }, syncing],
    ["the price is still read", { units: 10n ** 18n }, read],
    ["the units are unread", {}, read],
  ] as const)("shows nothing while %s", (_, line, sync) => {
    expect(lineFigure(line, false, sync)).toBeUndefined()
  })
})

describe("selectRangeMove", () => {
  const chart = (first: bigint) => ({ prices: [first, 1n], at: [0, 1], direction: "flat" } as const)

  it.each([
    ["1D", ready(-418), undefined, { direction: "down", percent: "4.18" }],
    ["1D", ready(0), undefined, { direction: "flat", percent: "0.00" }],
    ["1M", ready(-418), chart(240_163_000_000n), { direction: "down", percent: "27.99" }],
    ["1W", ready(-418), chart(172_925_000_000n), { direction: "flat", percent: "0.00" }],
    ["1Y", ready(-418), chart(86_462_500_000n), { direction: "up", percent: "100.00" }],
  ] as const)("on %s moves by the range, not the day", (range, change, drawn, move) => {
    expect(selectRangeMove(ready(PRICE), change, drawn, range)).toEqual({ ...move, range })
  })

  it.each([
    ["no price", pending, ready(-418), chart(1n), "1M"],
    ["no change on 1D", ready(PRICE), pending, chart(1n), "1D"],
    ["no chart on 1M", ready(PRICE), ready(-418), undefined, "1M"],
    ["a failed chart on 1H", ready(PRICE), ready(-418), "failed", "1H"],
  ] as const)("is absent with %s", (_, price, change, drawn, range) => {
    expect(selectRangeMove(price, change, drawn, range)).toBeUndefined()
  })
})
