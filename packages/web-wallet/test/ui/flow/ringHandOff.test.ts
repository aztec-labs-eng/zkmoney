// @vitest-environment node
import { describe, expect, it } from "vitest"
import { shownRing } from "../../../src/ui/parts/flow/RingStage/ringHandOff"
import type { RingPhase } from "../../../src/ui/parts/flow/RingLoader/RingLoader"

describe("ring hand-off", () => {
  it.each<[RingPhase, RingPhase, RingPhase]>([
    ["bridging", "arriving", "bridging"],
    ["bridging", "arrived", "bridging"],
    ["bridging", "failed", "bridging"],
    ["arriving", "arrived", "arriving"],
    ["arriving", "failed", "arriving"],
    ["arriving", "bridging", "bridging"],
    ["arrived", "bridging", "bridging"],
    ["failed", "arriving", "arriving"],
    ["arriving", "arriving", "arriving"],
  ])("landed on %s, heading to %s, shows %s", (landed, target, shown) => {
    expect(shownRing(landed, target)).toBe(shown)
  })
})
