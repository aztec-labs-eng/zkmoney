/**
 * The admission rules run headless over the figures a front hands them: a deposit admits an earned
 * tag once it reaches the lower of the signed floor and the build's earned ask, a bought tag is
 * never admitted at that ask, and a refund carries the entry only when it met the same floor.
 */
import { describe, expect, it } from "vitest"
import type { PendingRegistrationRecord, SipaDeposit } from "@obsidion/front-core/headless"
import {
  admissionFloor,
  depositAdmitted,
  refundedEntry,
  type AdmissionRules,
} from "../../src/registration/admission"

const unused = () => {
  throw new Error("no sweep here converts units")
}
/** A build that asks 10 for an earned tag and 20 for a bought one; a floor is its fee plus its minimum. */
const rules: AdmissionRules = {
  askedTotal: (kind) => (kind === "earned_tag" ? 10n : 20n),
  askOverrideName: (kind) => kind,
  registrationFloor: ({ min, fee }) => min + fee,
  parseUnits: unused,
  formatUnits: unused,
}
const SIPA = `0x${"5a".repeat(20)}`
const signed = (fee: bigint, min: bigint) =>
  ({ deadline: 1, fee: String(fee), minDeposit: String(min) } as PendingRegistrationRecord["terms"])
const held = (amount: bigint) => ({ sipaAddress: SIPA, heldBalance: String(amount) } as SipaDeposit)

describe("the admission floor", () => {
  it.each([
    ["no signed schedule", undefined, 10n],
    ["a signed floor under the earned ask", signed(2n, 3n), 5n],
    ["a signed floor over the earned ask", signed(8n, 7n), 10n],
  ])("is the earned ask or the signed floor, whichever is lower: %s", (_, terms, floor) => {
    expect(admissionFloor(rules, { terms })).toBe(floor)
  })
})

describe("a deposit admits", () => {
  const terms = signed(2n, 3n)
  it.each([
    ["a drawn tag at its floor", "random" as const, 5n, true],
    ["a drawn tag short of it", "random" as const, 4n, false],
    ["a bought tag at the same floor", "paid" as const, 5n, false],
  ])("%s", (_, route, amount, admitted) => {
    expect(depositAdmitted(rules, { terms, route }, held(amount))).toBe(admitted)
  })

  // A sweep credited in two parts: 2 and 2, with its fee of 1 on the latest part.
  const parts = [
    { inboxIndex: "7", sweepTxHash: "0xsplit", credit: "2", fee: "0" },
    { inboxIndex: "8", sweepTxHash: "0xsplit", credit: "2", fee: "1" },
  ] as const
  it.each([
    ["claimed", { sweeps: parts.map(({ credit, ...p }) => ({ ...p, netAmount: credit })) }],
    [
      "seen and not yet claimed",
      { pendingSweeps: parts.map(({ credit, ...p }) => ({ ...p, amount: credit })) },
    ],
  ])("a sweep credited in parts, %s, by all it took", (_, swept) => {
    const deposit = { ...held(0n), ...swept } as SipaDeposit
    expect(depositAdmitted(rules, { terms, route: "random" }, deposit)).toBe(true)
  })
})

describe("a refund's entry", () => {
  it("carries onto the record only when the refund met the floor", () => {
    const record = { terms: signed(2n, 3n), sipaAddress: SIPA }
    const txHash = `0x${"ab".repeat(32)}` as const
    expect(refundedEntry(rules, record, { amount: 4n, txHash })).toBeUndefined()
    expect(refundedEntry(rules, record, { amount: 5n, txHash })).toEqual({
      sipaAddress: SIPA,
      recoveryTxHash: txHash,
      amount: "5",
    })
  })
})
