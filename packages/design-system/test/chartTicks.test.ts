import { describe, expect, it } from "vitest"
import { chartTicks } from "../src/components/StackedBarChart"

describe("chartTicks", () => {
  it("steps in round numbers from zero to at or above the tallest bar", () => {
    expect(chartTicks(16032)).toEqual([0, 10000, 20000])
    expect(chartTicks(14000)).toEqual([0, 5000, 10000, 15000])
    expect(chartTicks(2300)).toEqual([0, 1000, 2000, 3000])
    expect(chartTicks(120)).toEqual([0, 50, 100, 150])
  })

  it("is zero alone with nothing to show", () => {
    expect(chartTicks(0)).toEqual([0])
    expect(chartTicks(Number.NaN)).toEqual([0])
  })
})
