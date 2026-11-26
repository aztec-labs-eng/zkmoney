import { describe, expect, it } from "vitest"
import { LIVE_DEPOSIT_PHASES } from "@obsidion/front-core/headless"
import { DEPOSIT_PHASE_COPY } from "../../src/deposit/depositPhase"

describe("the live phases", () => {
  it("are the phases whose copy has a live line", () => {
    for (const [phase, copy] of Object.entries(DEPOSIT_PHASE_COPY))
      expect(LIVE_DEPOSIT_PHASES.has(phase as never)).toBe(copy.live !== undefined)
  })
})
