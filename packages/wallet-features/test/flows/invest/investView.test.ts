// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { AssetPrice, QueryState } from "@obsidion/front-core/headless"
import {
  dayMove,
  chartPointView,
  priceUsd,
  selectChartView,
  selectPriceView,
  unitsUsd,
} from "../../../src/flows/invest/investView"
import { formatDateLabel, formatTimeLabel } from "../../../src/dateLabels"

/** $1,729.25 at 8 decimals. */
const PRICE: AssetPrice = { usd: 172_925_000_000n, at: 100 }

const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const pending = { status: "pending", refreshing: true } as const
const failed = { status: "failed", error: new Error("down"), refreshing: false } as const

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
