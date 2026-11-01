// @vitest-environment node
// The pending step's routing over a record's facts: where it stands, and whether its tag settles.
import { describe, expect, it } from "vitest"
import type { RegistrationStage } from "@obsidion/front-core"
import {
  pendingAddressState,
  pendingRecordState,
  type PendingAddressFacts,
} from "../../../../src/features/onboarding/OnboardingScreen/pendingStep"
import { pendingRecord, ticketBoundTerms } from "../../../support/registrationFixtures"
import { PAID, RANDOM } from "../../../support/registrationPrices"

const NOW = 1_000_000_000_000
const record = pendingRecord({ route: "random" })

/** A reserved address at a live quote that nothing funds or refunds: its tag settles. */
function facts(over: Partial<PendingAddressFacts> = {}): PendingAddressFacts {
  return {
    record,
    terms: null,
    state: pendingRecordState(record, "reserved", null),
    paylinkStashed: false,
    ticketBlocked: false,
    depositAdmitted: false,
    refunded: false,
    depositSeen: 0n,
    sweepFee: 0n,
    expectedEarned: false,
    feeWaived: false,
    signedQuote: undefined,
    claimDeadline: NOW / 1000 + 60,
    registrationsPaused: false,
    nowMs: NOW,
    ...over,
  }
}

describe("where the open record stands", () => {
  it.each<[RegistrationStage | undefined, boolean, boolean, boolean]>([
    // stage, open, custody, awaiting
    [undefined, false, false, false],
    ["reserved", true, false, true],
    ["funding", true, false, true],
    ["received", true, true, false],
    ["crediting", true, true, false],
    ["registered", false, false, false],
    ["failed", false, false, false],
  ])("at %s", (stage, open, custody, awaiting) => {
    expect(pendingRecordState(record, stage, null)).toMatchObject({
      openPending: open,
      custodyHeld: custody,
      awaitingDeposit: awaiting,
    })
  })

  it("holds nothing without a record", () => {
    expect(pendingRecordState(null, "reserved", null).openPending).toBe(false)
  })

  it("asks no deposit while a link's burn funds the address", () => {
    const terms = ticketBoundTerms()
    expect(pendingRecordState(record, "funding", terms).linkBurnOut).toBe(true)
    expect(pendingRecordState(record, "reserved", terms).linkBurnOut).toBe(false)
    expect(pendingRecordState(record, "funding", null).linkBurnOut).toBe(false)
  })
})

describe("the tag settles", () => {
  it("on an address no link funds, at a live quote, while registrations take deposits", () => {
    expect(pendingAddressState(facts()).settles).toBe(true)
  })

  it.each<[string, Partial<PendingAddressFacts>]>([
    ["no record", { record: null, state: pendingRecordState(null, "reserved", null) }],
    ["a stage still unknown", { state: pendingRecordState(record, undefined, null) }],
    ["a link on this tab that funds it", { paylinkStashed: true }],
    [
      "a link's burn on its way",
      { state: pendingRecordState(record, "funding", ticketBoundTerms()) },
    ],
    ["a link refused on its terms", { ticketBlocked: true }],
    ["a lapsed quote", { claimDeadline: NOW / 1000 - 1 }],
    ["an admitted deposit", { depositAdmitted: true }],
    ["paused registrations", { registrationsPaused: true }],
    [
      "a deposit the earned price must refund",
      { expectedEarned: true, depositSeen: 1n, sweepFee: BigInt(RANDOM.fee) + 1n },
    ],
    ["an earned quote the signer priced at standard", { expectedEarned: true, signedQuote: PAID }],
  ])("never under %s", (_, over) => {
    expect(pendingAddressState(facts(over)).settles).toBe(false)
  })
})

describe("the quote", () => {
  it("lapses only while the address waits on a deposit nothing reached", () => {
    const lapsed = { claimDeadline: NOW / 1000 - 1 }
    expect(pendingAddressState(facts(lapsed)).quoteExpired).toBe(true)
    expect(pendingAddressState(facts({ ...lapsed, depositSeen: 1n })).quoteExpired).toBe(false)
    expect(pendingAddressState(facts({ ...lapsed, depositAdmitted: true })).quoteExpired).toBe(
      false,
    )
    const custody = pendingRecordState(record, "received", null)
    expect(pendingAddressState(facts({ ...lapsed, state: custody })).quoteExpired).toBe(false)
    expect(pendingAddressState(facts({ claimDeadline: undefined })).quoteExpired).toBe(false)
  })

  it("an earned quote that waives the fee at the earned floor agrees with the promise", () => {
    const earned = { expectedEarned: true, signedQuote: RANDOM }
    expect(pendingAddressState(facts({ ...earned, feeWaived: true })).quoteMismatch).toBe(false)
    expect(pendingAddressState(facts(earned)).quoteMismatch).toBe(true)
  })

  it("a disagreeing quote replaces an address nothing reached, and watches one something did", () => {
    const differs = { expectedEarned: true, signedQuote: PAID }
    expect(pendingAddressState(facts(differs)).replaceUnfunded).toBe(true)
    expect(pendingAddressState(facts({ ...differs, depositSeen: 1n })).replaceUnfunded).toBe(false)
    const funded = facts({ ...differs, record: { ...record, fundedAt: 1 } })
    expect(pendingAddressState(funded).replaceUnfunded).toBe(false)
  })

  it("a lapsed disagreeing quote is a refresh, not a mismatch", () => {
    const lapsed = { expectedEarned: true, signedQuote: PAID, claimDeadline: NOW / 1000 - 1 }
    expect(pendingAddressState(facts(lapsed))).toMatchObject({
      quoteExpired: true,
      quoteMismatch: false,
    })
  })
})

describe("a link on this tab", () => {
  it("claims the address while the quote is live, and steps aside once it lapses", () => {
    expect(pendingAddressState(facts({ paylinkStashed: true })).paylinkPending).toBe(true)
    const lapsed = facts({ paylinkStashed: true, claimDeadline: NOW / 1000 - 1 })
    expect(pendingAddressState(lapsed).paylinkPending).toBe(false)
  })
})

describe("a refund", () => {
  it("is owed only for an earned tag that something reached", () => {
    const short = { sweepFee: BigInt(RANDOM.fee) + 1n }
    expect(pendingAddressState(facts({ ...short, expectedEarned: true })).needsRefund).toBe(false)
    expect(pendingAddressState(facts({ ...short, depositSeen: 1n })).needsRefund).toBe(false)
    expect(
      pendingAddressState(facts({ ...short, expectedEarned: true, refunded: true })).needsRefund,
    ).toBe(true)
  })

  it("counts a deposit seen only while the address waits on one", () => {
    const custody = pendingRecordState(record, "received", null)
    expect(pendingAddressState(facts({ depositSeen: 1n })).depositSeenAny).toBe(true)
    expect(pendingAddressState(facts({ depositSeen: 1n, state: custody })).depositSeenAny).toBe(
      false,
    )
  })
})
