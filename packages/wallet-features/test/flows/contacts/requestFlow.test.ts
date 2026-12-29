import { describe, expect, it } from "vitest"
import { newOutgoingRequest } from "../../../src/flows/contacts/requestFlow"

const NOW = 1_800_000_000_000

describe("newOutgoingRequest", () => {
  it("mints a pending outgoing contact row with exact base units", () => {
    const row = newOutgoingRequest("alice", "25.50", 9, NOW)
    expect(row).not.toBeNull()
    expect(row).toMatchObject({
      contactTag: "alice",
      asset: "DAI",
      direction: "outgoing",
      status: "pending",
      createdAt: NOW,
      kind: "contact",
      amountAtomic: "25500000000",
      tokenDecimals: 9,
    })
    expect(row!.id).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("keeps a trimmed note and drops a blank one", () => {
    expect(newOutgoingRequest("alice", "1", 9, NOW, "  dinner ")!.note).toBe("dinner")
    expect(newOutgoingRequest("alice", "1", 9, NOW, "   ")!.note).toBeUndefined()
    expect(newOutgoingRequest("alice", "1", 9, NOW)!.note).toBeUndefined()
  })

  it("rejects non-positive and unparseable amounts", () => {
    expect(newOutgoingRequest("alice", "0", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "-3", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "nope", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "", 9, NOW)).toBeNull()
  })

  it("rejects what the amount field rejects: notation, spaces, sub-cents and unsafe numbers", () => {
    expect(newOutgoingRequest("alice", "1e3", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", " 1", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "1.111", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "9007199254740993", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", ".5", 9, NOW)!.amountAtomic).toBe("500000000")
  })

  it("rejects sub-cent amounts and keeps exact base units for cents", () => {
    expect(newOutgoingRequest("alice", "0.0000001", 18, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "0.01", 18, NOW)!.amountAtomic).toBe("10000000000000000")
  })
})
