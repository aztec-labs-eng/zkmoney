// @vitest-environment node
/** The approvals-left header of a move's step list. */
import { describe, expect, it } from "vitest"
import { fmt } from "../../src/lib/fmt"
import { approvalsLeft } from "../../src/ui/parts/MoveSteps/MoveSteps"
import copy from "../../src/ui/parts/MoveSteps/MoveSteps.copy"

describe("approvalsLeft", () => {
  it("counts the approvals left, as an upper bound where the count is one", () => {
    expect(approvalsLeft(1)).toBe(copy.left.one)
    expect(approvalsLeft(3)).toBe(fmt(copy.left.count, { count: 3 }))
    expect(approvalsLeft(3, true)).toBe(fmt(copy.left.upTo, { count: 3 }))
  })

  it("says nothing when none are left or the number is unknown", () => {
    expect(approvalsLeft(0)).toBe("")
    expect(approvalsLeft(undefined, true)).toBe("")
  })
})
