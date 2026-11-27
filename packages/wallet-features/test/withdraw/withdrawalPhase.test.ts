import { describe, expect, it } from "vitest"
import { LIVE_WITHDRAWAL_PHASES, type WithdrawalPhase } from "@obsidion/front-core/headless"
import { WITHDRAWAL_PHASE_COPY } from "../../src/withdraw/withdrawalPhase"

const PHASES = Object.keys(WITHDRAWAL_PHASE_COPY) as WithdrawalPhase[]

describe("withdrawal copy", () => {
  it("gives a live line to exactly the phases the bell shows live", () => {
    for (const phase of PHASES)
      expect(LIVE_WITHDRAWAL_PHASES.has(phase)).toBe(
        WITHDRAWAL_PHASE_COPY[phase].live !== undefined,
      )
  })
})
