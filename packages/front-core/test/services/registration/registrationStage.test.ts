import { describe, expect, it } from "vitest"

import {
  depositOwed,
  fundsIn,
  registrationStage,
  type PendingRegistrationRecord,
  type RegistrationStageInputs,
  type SIPADepositRecord,
} from "../../../src/index.js"

const SIPA = "0x00000000000000000000000000000000000000c3"

function record(over: Partial<PendingRegistrationRecord> = {}): PendingRegistrationRecord {
  return {
    account: "0x00000000000000000000000000000000000000aa",
    tag: "alice",
    nameHash: `0x${"77".repeat(32)}`,
    l2Address: `0x${"cd".repeat(32)}`,
    l1ChainId: 11155111,
    sipaAddress: SIPA,
    depositToken: `0x${"bb".repeat(20)}`,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: 1_700_000_000_000,
    ...over,
  }
}

/** A rail deposit; funded (nonzero amount) unless overridden. */
const dep = (over: Partial<SIPADepositRecord>): SIPADepositRecord =>
  ({ phase: "broadcast", amount: "5", ...over } as SIPADepositRecord)

const burn = (phase: string, recipient = SIPA) => ({ recipient, phase })

const stage = (
  over: Partial<PendingRegistrationRecord> = {},
  inputs: Partial<RegistrationStageInputs> = {},
) => registrationStage(record(over), inputs)

describe("registrationStage", () => {
  it("reads an owed deposit as reserved", () => {
    expect(stage()).toBe("reserved")
    expect(stage({}, { deposit: dep({ amount: "0" }) })).toBe("reserved")
  })

  it("reads a balance as received only once it is known to cover the floor", () => {
    expect(stage({}, { deposit: dep({ phase: "broadcast", amount: "5" }) })).toBe("reserved")
    expect(stage({ fundedAt: 1 }, { deposit: dep({ phase: "broadcast", amount: "5" }) })).toBe(
      "received",
    )
    expect(stage({}, { deposit: dep({ phase: "funded" }) })).toBe("received")
    expect(stage({}, { deposit: dep({ phase: "recovered" }) })).toBe("reserved")
    expect(stage({ fundedAt: 1 }, { deposit: dep({ phase: "recovered" }) })).toBe("reserved")
    expect(
      stage({ fundedAt: 1 }, { deposit: dep({ phase: "recovered" }), burns: [burn("done")] }),
    ).toBe("reserved")
    expect(stage({}, { deposit: dep({ phase: "failed" }) })).toBe("reserved")
  })

  it("reads a ticket signup's burn to the address as funding until the funds are seen", () => {
    expect(stage({}, { burns: [burn("finalizing_l1")] })).toBe("funding")
    expect(stage({}, { burns: [burn("failed")] })).toBe("reserved")
    expect(stage({}, { burns: [burn("recovered")] })).toBe("reserved")
    expect(stage({}, { burns: [burn("done", `0x${"ee".repeat(20)}`)] })).toBe("reserved")
    expect(stage({ fundedAt: 1 }, { burns: [burn("done")] })).toBe("received")
  })

  it("reads the furthest stage the record and rail show", () => {
    expect(stage({ fundedAt: 1 })).toBe("received")
    expect(stage({ fundedAt: 1 }, { deposit: dep({ phase: "sweeping" }) })).toBe("sweeping")
    expect(stage({ fundedAt: 1, sweptAt: 2 }, { deposit: dep({ phase: "sweeping" }) })).toBe(
      "claiming",
    )
    expect(stage({ sweptAt: 2 }, { deposit: dep({ phase: "pendingClaim" }) })).toBe("crediting")
    expect(stage({ phase: "confirmed" })).toBe("registered")
    expect(stage({ phase: "failed_taken" })).toBe("failed")
    expect(stage({ phase: "failed_terminal" })).toBe("failed")
  })

  it("reads a sweep the record stamped before any funded stamp as claiming", () => {
    expect(stage({ phase: "awaiting_deposit", sweptAt: 2 })).toBe("claiming")
    expect(stage({ phase: "awaiting_deposit", sweepTxHash: `0x${"5e".repeat(32)}` })).toBe(
      "claiming",
    )
  })
})

describe("the two questions every surface asks", () => {
  it("asks for the deposit only while it is owed, and never once funds are in", () => {
    expect(depositOwed("reserved")).toBe(true)
    for (const s of ["funding", "received", "sweeping", "claiming", "crediting"] as const) {
      expect(depositOwed(s)).toBe(false)
    }
    for (const s of ["received", "sweeping", "claiming", "crediting"] as const) {
      expect(fundsIn(s)).toBe(true)
    }
    for (const s of ["reserved", "funding", "registered", "failed"] as const) {
      expect(fundsIn(s)).toBe(false)
    }
  })
})
