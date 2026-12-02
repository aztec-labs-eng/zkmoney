/**
 * The owed registration runs headless over what its hooks read: only a record still owed its
 * deposit is owed, and the deposit screen hands it to the pending step's check only while it needs
 * attention: a ticket signup funds it, its publish stalled, an admitting deposit reached a funded
 * record, a refund took the deposit back, or paused registrations price nothing to ask. A lapsed
 * quote or one signed without a schedule stays the deposit screen's.
 */
import { describe, expect, it } from "vitest"
import type { PendingRegistrationRecord, RegistrationTerms } from "@obsidion/front-core/headless"
import {
  owedRecord,
  owedRegistration,
  selectDepositEntry,
} from "../../../src/flows/registration/owedRegistration"

const NOW_MS = 1_000_000
const record = { phase: "awaiting_deposit" } as PendingRegistrationRecord
const terms = (over: Partial<RegistrationTerms>) =>
  ({ deadline: NOW_MS / 1000 + 60, fee: "1", minDeposit: "2", ...over } as RegistrationTerms)
const reads = {
  terms: terms({}),
  stalled: false,
  admitted: false,
  refunded: false,
  paused: false,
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
    expect(owedRegistration(null, reads)).toBeNull()
  })

  it.each([
    ["a live, signed, unfunded deposit", {}],
    ["an expired quote", { terms: terms({ deadline: NOW_MS / 1000 - 1 }) }],
    ["a claim signed without a schedule", { terms: terms({ fee: undefined }) }],
  ])("lets the deposit screen ask for %s", (_, over) => {
    expect(owedRegistration(record, { ...reads, ...over })).toEqual({ record, needsCheck: false })
  })

  it("leaves an admitting deposit to the screen until the record is funded", () => {
    const admitted = { ...reads, admitted: true }
    expect(owedRegistration(record, admitted)).toMatchObject({ needsCheck: false })
    const funded = { ...record, phase: "funded" } as PendingRegistrationRecord
    expect(owedRegistration(funded, admitted)).toMatchObject({ needsCheck: true })
  })

  it.each([
    ["a ticket signup", { terms: terms({ paylinkFunded: true, paylinkId: "link" }) }],
    ["a stalled publish", { stalled: true }],
    ["a refunded deposit", { refunded: true }],
    ["paused registrations", { paused: true }],
  ])("hands %s to the pending step's check", (_, over) => {
    expect(owedRegistration(record, { ...reads, ...over })).toMatchObject({
      needsCheck: true,
    })
  })
})

describe("selectDepositEntry", () => {
  const open = { ...record, sipaAddress: "0xAbC" } as PendingRegistrationRecord
  const owed = (needsCheck: boolean) => ({ record: open, needsCheck })

  it("is the deposit sheet's for the owed record that needs no check", () => {
    expect(selectDepositEntry(owed(false), { ...open, sipaAddress: "0xabc" }, true)).toBe(true)
  })

  it.each([
    ["a record that needs a check", owed(true), open],
    ["nothing owed yet", null, open],
    ["another record", owed(false), { ...open, sipaAddress: "0xdef" }],
    ["no record", owed(false), null],
  ])("is the pending step's for %s", (_, o, r) => {
    expect(selectDepositEntry(o, r, true)).toBe(false)
  })

  it("enters the wallet first for a record awaiting its deposit", () => {
    expect(selectDepositEntry(null, open, false)).toBe(true)
  })

  it.each([
    [
      "a ticket sign-up, whose link funds it",
      { terms: terms({ paylinkFunded: true, paylinkId: "l" }) },
    ],
    ["a record past its deposit", { phase: "funded" }],
  ])("keeps %s on the pending step before the wallet is entered", (_, over) => {
    expect(selectDepositEntry(null, { ...open, ...over } as PendingRegistrationRecord, false)).toBe(
      false,
    )
  })
})
