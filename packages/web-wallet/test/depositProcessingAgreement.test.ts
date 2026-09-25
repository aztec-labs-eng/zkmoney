/**
 * The activity row, the deposit sheets and the live notification name a waiting deposit's reason in one vocabulary.
 * The notification's label is front-core's `SIPA_PROCESSING_COPY[kind].short` (BridgeNotificationProducer tests).
 */
import { describe, expect, it } from "vitest"
import { SIPA_PROCESSING_COPY, type SipaProcessingState } from "@obsidion/front-core"
import { depositRowSubline, STUCK_SUBLINE } from "../src/ui/screens/activityView"
import { processingCopy } from "../src/features/deposit/processingCopy"

const AT = 1_000

const states: Record<SipaProcessingState["reason"]["kind"], SipaProcessingState> = {
  "capacity": {
    reason: {
      kind: "capacity",
      requiredAtomic: 2n,
      availableAtomic: 1n,
      refill: { status: "unknown" },
      decimals: 18,
      observedAt: AT,
    },
    blocker: { kind: "capacity", observedAt: AT },
  },
  "ceiling": {
    reason: {
      kind: "ceiling",
      requiredAtomic: 2n,
      ceilingAtomic: 1n,
      decimals: 18,
      observedAt: AT,
    },
    blocker: { kind: "ceiling", observedAt: AT },
  },
  "operation-cap": {
    reason: { kind: "operation-cap", observedAt: AT },
    blocker: { kind: "operation-cap", observedAt: AT },
  },
  "processing": {
    reason: { kind: "processing", availableAtomic: 1n, decimals: 18, observedAt: AT },
  },
  "checking": { reason: { kind: "checking" } },
  "unavailable": { reason: { kind: "unavailable", cause: "capacity-unread" } },
}

describe("a waiting deposit's reason", () => {
  it("reads the same on the row, the sheet and the notification", () => {
    for (const [kind, state] of Object.entries(states)) {
      const copy = SIPA_PROCESSING_COPY[kind as keyof typeof states]
      expect(depositRowSubline(state, true)).toBe(copy.short)
      expect(processingCopy(state, "DAI").headline).toBe(copy.headline)
    }
  })

  it("shows a blocker on the row at once, and other reasons only past the stuck clock", () => {
    expect(depositRowSubline(states.capacity, false)).toBe("Waiting for capacity")
    expect(depositRowSubline(states.ceiling, false)).toBe("Too large to process")
    expect(depositRowSubline(states.processing, false)).toBeUndefined()
    expect(depositRowSubline(states.checking, false)).toBeUndefined()
    expect(depositRowSubline(states.unavailable, false)).toBeUndefined()
  })

  it("keeps the stuck wording where no reason is known", () => {
    expect(depositRowSubline(undefined, true)).toBe(STUCK_SUBLINE)
    expect(depositRowSubline(undefined, false)).toBeUndefined()
  })
})
