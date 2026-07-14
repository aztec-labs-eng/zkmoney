import { describe, expect, it } from "vitest"
import { assertRecipientResolvable } from "@/migration/reclaimDeps"

const CANON = 3984303557

describe("assertRecipientResolvable (R3 recipient gate)", () => {
  it("passes when the Registry record is on the canonical rollup", () => {
    expect(() => assertRecipientResolvable("resolved", "alice", CANON)).not.toThrow()
  })

  it("throws with the flip-registry remedy when the record is on a stale rollup", () => {
    expect(() => assertRecipientResolvable("staleRollup", "alice", CANON)).toThrow(
      /canonical rollup/,
    )
    expect(() => assertRecipientResolvable("staleRollup", "alice", CANON)).toThrow(/flip-registry/)
  })

  it("throws when the tag is unregistered (never silently resolves)", () => {
    expect(() => assertRecipientResolvable("notFound", "alice", CANON)).toThrow(
      /not registered on L1/,
    )
  })
})
