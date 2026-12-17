/**
 * The owed registration runs headless over what its hooks read: only a record still owed its
 * deposit is owed, and the deposit screen hands it to the pending step's check only while it needs
 * attention: a ticket signup funds it, its publish stalled, an admitting deposit reached a funded
 * record, or a refund took the deposit back. A lapsed quote, one signed without a schedule, and paused
 * registrations stay the deposit screen's.
 */
import { describe, expect, it } from "vitest"
import type { PendingRegistrationRecord, RegistrationTerms } from "@obsidion/front-core/headless"
import {
  owedRecord,
  owedRegistration,
  selectDepositEntry,
  selectDepositRoute,
  selectDepositShow,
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

describe("selectDepositRoute", () => {
  const open = { ...record, tag: "alice", sipaAddress: "0xabc" } as PendingRegistrationRecord
  it.each([
    [
      "Home with its sheet for an owed registration that needs no check",
      { record: open, needsCheck: false },
      "/",
    ],
    [
      "the pending step for one that needs a check",
      { record: open, needsCheck: true },
      "/claim/alice",
    ],
    ["the deposit page with nothing owed", null, "/deposit"],
  ] as const)("leads to %s", (_, owed, to) => {
    expect(selectDepositRoute(owed)).toBe(to)
  })
})

describe("selectDepositShow", () => {
  it.each([
    ["the page waits on the stage", { to: "/deposit", stageUnread: true }, "wait"],
    ["the page shows the deposit", { to: "/deposit", stageUnread: false }, "screen"],
    ["the page opens Home's sheet", { to: "/", stageUnread: false }, { to: "/", sheet: true }],
    ["the page goes to a claim", { to: "/claim/al", stageUnread: false }, { to: "/claim/al" }],
    [
      "Add money waits on the verdict",
      { to: "/deposit", stageUnread: false, verdict: "checking" },
      "wait",
    ],
    [
      "Add money waits while held",
      { to: "/deposit", stageUnread: false, verdict: "holding" },
      "wait",
    ],
    [
      "Add money sends a gate to the page",
      { to: "/deposit", stageUnread: false, verdict: "upgrade" },
      { to: "/deposit" },
    ],
    [
      "Add money sends another route to the page",
      { to: "/", stageUnread: false, verdict: "open" },
      { to: "/deposit" },
    ],
    [
      "Add money waits on the stage",
      { to: "/deposit", stageUnread: true, verdict: "open" },
      "wait",
    ],
    [
      "Add money shows the deposit",
      { to: "/deposit", stageUnread: false, verdict: "open" },
      "screen",
    ],
  ] as const)("%s", (_, input, expected) => {
    expect(selectDepositShow(input)).toEqual(expected)
  })
})
