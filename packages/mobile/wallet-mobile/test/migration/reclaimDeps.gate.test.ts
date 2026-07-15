import { describe, expect, it } from "vitest"
import {
  assertRecipientIsSelf,
  assertRecipientResolvable,
  recordNeedsHeal,
} from "@/migration/reclaimDeps"

const CANON = 3984303557
const SELF = "0x" + "ab".repeat(32)
const OTHER = "0x" + "cd".repeat(32)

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

describe("recordNeedsHeal (pre-exit self-heal trigger)", () => {
  const resolved = (l2Address: string) =>
    ({ status: "resolved", l2Address, rollupId: String(CANON) }) as never

  it("heals a stale-rollup record", () => {
    expect(recordNeedsHeal({ status: "staleRollup" } as never, SELF)).toBe(true)
  })

  it("heals a canonical record naming another wallet", () => {
    expect(recordNeedsHeal(resolved(OTHER), SELF)).toBe(true)
  })

  it("leaves a correct record alone (case-insensitive)", () => {
    expect(recordNeedsHeal(resolved(SELF.toUpperCase().replace("0X", "0x")), SELF)).toBe(false)
  })

  it("does not attempt to heal an unregistered tag", () => {
    expect(recordNeedsHeal({ status: "notFound" } as never, SELF)).toBe(false)
  })
})

describe("assertRecipientIsSelf (SIPA identity binding)", () => {
  it("passes when the record names this wallet, any casing", () => {
    expect(() =>
      assertRecipientIsSelf(SELF.toUpperCase().replace("0X", "0x"), SELF, "alice"),
    ).not.toThrow()
  })

  it("throws when the record names another wallet's L2 address", () => {
    expect(() => assertRecipientIsSelf(OTHER, SELF, "alice")).toThrow(
      /never be discovered or claimed/,
    )
  })
})
