import { describe, expect, it } from "vitest"
import {
  WITHDRAWAL_STEPS,
  withdrawalStepIndex,
} from "../../../src/core/services/bridge/withdrawalSteps"
import type { WithdrawalPhase } from "../../../src/core/services/bridge/types"

describe("withdrawalStepIndex", () => {
  it("advances one rung per phase, in order", () => {
    const phases: WithdrawalPhase[] = ["submitting", "l2_mined", "awaiting_proven", "finalizing_l1"]
    expect(phases.map(withdrawalStepIndex)).toEqual([0, 1, 2, 3])
  })

  it("puts `done` past the last rung so every rung reads complete", () => {
    expect(withdrawalStepIndex("done")).toBe(WITHDRAWAL_STEPS.length)
  })

  it("parks `failed` inside the ladder", () => {
    expect(withdrawalStepIndex("failed")).toBeLessThan(WITHDRAWAL_STEPS.length)
  })

  it("keeps one rung per non-failed phase", () => {
    expect(WITHDRAWAL_STEPS.map((step) => step.phase)).toEqual([
      "submitting",
      "l2_mined",
      "awaiting_proven",
      "finalizing_l1",
      "done",
    ])
  })
})
