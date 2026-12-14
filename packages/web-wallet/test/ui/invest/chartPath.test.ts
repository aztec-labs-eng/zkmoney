import { describe, expect, it } from "vitest"
import { chartPath } from "../../../src/ui/invest/PriceChart/chartPath"

describe("chartPath", () => {
  it("runs oldest to newest across the box, the lowest price on the bottom edge and the highest on the top", () => {
    expect(chartPath([10n, 30n, 20n], 100, 40)).toEqual({
      line: "M0.00,40.00L50.00,0.00L100.00,20.00",
      area: "M0.00,40.00L50.00,0.00L100.00,20.00L100,40L0,40Z",
      points: [
        { x: 0, y: 40 },
        { x: 50, y: 0 },
        { x: 100, y: 20 },
      ],
    })
  })

  it("draws equal prices as a level line across the middle", () => {
    expect(chartPath([7n, 7n], 100, 40)?.line).toBe("M0.00,20.00L100.00,20.00")
  })

  it("draws nothing for fewer than two prices", () => {
    expect(chartPath([], 100, 40)).toBeUndefined()
    expect(chartPath([5n], 100, 40)).toBeUndefined()
  })
})
