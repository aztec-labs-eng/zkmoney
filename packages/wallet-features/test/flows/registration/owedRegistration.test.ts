/**
 * The owed registration runs headless over what its hooks read: only a record still owed its
 * deposit is owed, and the deposit screen hands it to the pending step's check while a ticket
 * signup funds it, its quote expired, its claim signed no schedule, its publish stalled, an admitting
 * deposit reached a funded record, a refund took the deposit back, or its address is withheld.
 */
import { describe, expect, it } from "vitest"
import type { PendingRegistrationRecord, RegistrationTerms } from "@obsidion/front-core/headless"
import { owedRecord, owedRegistration } from "../../../src/flows/registration/owedRegistration"

const NOW_MS = 1_000_000
const record = { phase: "awaiting_deposit" } as PendingRegistrationRecord
const terms = (over: Partial<RegistrationTerms>) =>
  ({ deadline: NOW_MS / 1000 + 60, fee: "1", minDeposit: "2", ...over } as RegistrationTerms)
const reads = {
  terms: terms({}),
  stalled: false,
  admitted: false,
  refunded: false,
  withheld: false,
}

describe("owedRecord", () => {
  it("is the record while its stage owes the deposit", () => {
    expect(owedRecord({ record, stage: "reserved" })).toBe(record)
  })

  it.each([
    ["no open registration", null],
    ["unreadable records", { failed: true } as const],
    ["an unknown stage", { record, stage: undefined }],
    ["a deposit already in", { record, stage: "received" } as const],
  ])("is null for %s", (_, open) => {
    expect(owedRecord(open)).toBeNull()
  })
})

describe("owedRegistration", () => {
  it("is null without an owed record", () => {
    expect(owedRegistration(null, reads, NOW_MS)).toBeNull()
  })

  it("lets the deposit screen ask for a live, signed, unfunded deposit", () => {
    expect(owedRegistration(record, reads, NOW_MS)).toEqual({ record, needsCheck: false })
  })

  it("leaves an admitting deposit to the screen until the record is funded", () => {
    const admitted = { ...reads, admitted: true }
    expect(owedRegistration(record, admitted, NOW_MS)).toMatchObject({ needsCheck: false })
    const funded = { ...record, phase: "funded" } as PendingRegistrationRecord
    expect(owedRegistration(funded, admitted, NOW_MS)).toMatchObject({ needsCheck: true })
  })

  it.each([
    ["a ticket signup", { terms: terms({ paylinkFunded: true, paylinkId: "link" }) }],
    ["an expired quote", { terms: terms({ deadline: NOW_MS / 1000 - 1 }) }],
    ["a claim signed without a schedule", { terms: terms({ fee: undefined }) }],
    ["a stalled publish", { stalled: true }],
    ["a refunded deposit", { refunded: true }],
    ["an address withheld until its broadcast lands", { withheld: true }],
  ])("hands %s to the pending step's check", (_, over) => {
    expect(owedRegistration(record, { ...reads, ...over }, NOW_MS)).toMatchObject({
      needsCheck: true,
    })
  })
})
