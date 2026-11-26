import { describe, expect, it } from "vitest"
import {
  LIVE_WITHDRAWAL_PHASES,
  withdrawalSteps,
  type WithdrawalPhase,
} from "@obsidion/front-core/headless"
import { WITHDRAWAL_PHASE_COPY } from "../../src/withdraw/withdrawalPhase"

const PHASES = Object.keys(WITHDRAWAL_PHASE_COPY) as WithdrawalPhase[]

describe("withdrawal copy", () => {
  // "Proven", "finalized" and "proving" read as the proof the device makes; the wait on Ethereum
  // must never use them.
  it("never names the wait on Ethereum after a proof", () => {
    const shown = [
      ...PHASES.flatMap((p) => Object.values(WITHDRAWAL_PHASE_COPY[p])),
      ...withdrawalSteps(true).map((s) => s.label),
    ].filter((word): word is string => typeof word === "string")
    const localProof = WITHDRAWAL_PHASE_COPY.submitting.proving
    for (const word of shown.filter((w) => w !== localProof)) {
      expect(word).not.toMatch(/prov|finali/i)
    }
  })

  it("gives a live line to exactly the phases the bell shows live", () => {
    for (const phase of PHASES)
      expect(LIVE_WITHDRAWAL_PHASES.has(phase)).toBe(
        WITHDRAWAL_PHASE_COPY[phase].live !== undefined,
      )
  })
})
