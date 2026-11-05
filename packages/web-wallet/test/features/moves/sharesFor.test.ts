import { describe, expect, it } from "vitest"
import { sharesFor } from "../../../src/features/moves/MoveFundsSheet/MoveFundsSheet"

describe("sharesFor", () => {
  it("prices dollars in shares at the position's rate, capping at every share", () => {
    const position = { shares: 100n, value: 105n }
    expect(sharesFor(position, 21n)).toBe(20n)
    expect(sharesFor(position, 105n)).toBe(100n)
    expect(sharesFor(position, 200n)).toBe(100n)
    expect(sharesFor({ shares: 0n, value: 0n }, 5n)).toBe(0n)
  })
})
