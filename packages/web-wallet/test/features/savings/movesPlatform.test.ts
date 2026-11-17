import { parseUnits } from "viem"
import { describe, expect, it } from "vitest"
import { withdrawalLimitRefusal } from "../../../src/features/limits/withdrawalLimit"
import { movesPlatform } from "../../../src/features/savings/movesPlatform"
import { LIMIT } from "../../support/publicLimit"

const OVER_LIMIT = parseUnits(String(LIMIT), 18) + 1n
const CAP = parseUnits("1000000", 18)

describe("movesPlatform", () => {
  const { assertWithinLimit } = movesPlatform({} as never)

  it("holds a move into Savings to Main's withdrawal limit", () => {
    expect(() => assertWithinLimit("in", OVER_LIMIT, CAP)).toThrow(withdrawalLimitRefusal("public"))
  })

  it("holds a move out of Savings only to its portal's cap", () => {
    expect(() => assertWithinLimit("out", OVER_LIMIT, CAP)).not.toThrow()
    expect(() => assertWithinLimit("out", CAP + 1n, CAP)).toThrow(
      expect.objectContaining({ code: "move.overNetworkLimit" }),
    )
  })
})
