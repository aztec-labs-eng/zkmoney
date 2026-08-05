import { describe, expect, it } from "vitest"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { failureCode } from "../src/lib/analytics"
import { newlyClaimedRecords } from "../src/features/deposit/useSipaDeposits"

function record(over: Partial<SIPADepositRecord>): SIPADepositRecord {
  return {
    sipaAddress: "0xaaaa",
    recipientL2Address: "0x1",
    messageSecret: "0x2",
    recipientHash: "0x3",
    recoveryAddress: "0x4",
    l1ChainId: 31337,
    amount: "5",
    tokenSymbol: "BOLD",
    phase: "claimed",
    startTime: 1_000,
    endTime: 61_000,
    ...over,
  } as SIPADepositRecord
}

describe("newlyClaimedRecords", () => {
  it("reports a claim exactly once across repeated snapshots", () => {
    const seen = new Set<string>()
    const snapshot = [record({})]
    expect(newlyClaimedRecords(snapshot, seen)).toHaveLength(1)
    expect(newlyClaimedRecords(snapshot, seen)).toHaveLength(0)
  })

  it("ignores non-terminal phases and pre-seeded history", () => {
    const seen = new Set<string>(["0xold"])
    const snapshot = [
      record({ sipaAddress: "0xold" }),
      record({ sipaAddress: "0xpending", phase: "pendingClaim" }),
      record({ sipaAddress: "0xnew" }),
    ]
    const fresh = newlyClaimedRecords(snapshot, seen)
    expect(fresh.map((r) => r.sipaAddress)).toEqual(["0xnew"])
  })
})

describe("deposit failure codes", () => {
  it("labels a stale-identity resolve without echoing the tag", () => {
    expect(failureCode(new Error("execution reverted: UserNotFound(alice)"))).toBe(
      "user_not_registered",
    )
  })

  it("labels a locked-session resolve", () => {
    expect(
      failureCode(new Error("no account for this session — enter with your passkey first")),
    ).toBe("wallet_locked")
  })
})
