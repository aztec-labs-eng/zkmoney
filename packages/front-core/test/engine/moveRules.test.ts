import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { withdrawalLimitProblem } from "../../src/core/services/limits/amountLimits"
import {
  sharesBurnLimitProblem,
  sharesBurnMax,
  withdrawalMaxAtomic,
} from "../../src/core/services/limits/withdrawalLimit"
import { moveRules } from "../../src/engine/moveRules"
import { floorToCents } from "../../src/utils/amountText"

describe("moveRules", () => {
  it("reads a typed figure in base units, and nothing while it is empty, invalid or zero", () => {
    expect(moveRules.amountAtomic("10.25")).toBe(parseUnits("10.25", DEFAULT_DECIMALS))
    expect(moveRules.amountAtomic("5")).toBe(parseUnits("5", DEFAULT_DECIMALS))
    for (const text of ["", "0", "0.00", "2-", "1e3", "1.111", "9007199254740993"])
      expect(moveRules.amountAtomic(text), text).toBeUndefined()
  })

  it("applies front-core's floor and limits", () => {
    expect(moveRules).toMatchObject({
      floorToCents,
      withdrawalLimitProblem,
      withdrawalMaxAtomic,
      sharesBurnLimitProblem,
      sharesBurnMax,
    })
  })
})
