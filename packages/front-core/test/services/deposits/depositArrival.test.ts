import { describe, expect, it } from "vitest"
import {
  depositArrivalMinutes,
  depositArrivalSeconds,
} from "../../../src/core/services/deposits/depositArrival"

const grid = { l1GenesisTime: 0, slotDuration: 36 }

describe("depositArrivalSeconds", () => {
  it("counts sweep, the next slot, the sync tick, the proof and the mining slot", () => {
    expect(depositArrivalSeconds({ nowSeconds: 1000, ...grid })).toBe(1260 - 1000)
  })

  it("moves the credit by one slot when the sweep lands just after a slot boundary", () => {
    const before = 1116 - 120 - 1
    const after = 1116 - 120 + 1
    const creditedBefore = before + depositArrivalSeconds({ nowSeconds: before, ...grid })
    const creditedAfter = after + depositArrivalSeconds({ nowSeconds: after, ...grid })
    expect(creditedBefore).toBe(1224)
    expect(creditedAfter - creditedBefore).toBe(grid.slotDuration)
  })

  it("takes the caller's timings over the defaults", () => {
    const seconds = depositArrivalSeconds({
      nowSeconds: 1000,
      ...grid,
      sweepSeconds: 0,
      syncTickSeconds: 0,
      claimProofSeconds: 0,
    })
    expect(seconds).toBe(1044 - 1000)
  })
})

describe("depositArrivalMinutes", () => {
  it("rounds up to whole minutes and never says less than one", () => {
    expect(depositArrivalMinutes(0)).toBe(1)
    expect(depositArrivalMinutes(60)).toBe(1)
    expect(depositArrivalMinutes(61)).toBe(2)
    expect(depositArrivalMinutes(332)).toBe(6)
  })
})
