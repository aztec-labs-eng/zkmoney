// What the pending step and the deposit detail say about a retired or manual-only registration.
import { describe, expect, it } from "vitest"
import type { PendingRegistrationRecord, SipaDeposit } from "@obsidion/front-core/headless"
import {
  PENDING_URGENCY_MS,
  depositAddressRetired,
  manualSweepLine,
  pendingNudges,
  registrationDepositRead,
  registrationDepositWatched,
  retiredRestart,
  type PendingNudgeFacts,
} from "../../../src/flows/registration/registrationSurfaces"

const OLD = "0x00000000000000000000000000000000000000a1"
const NEW = "0x00000000000000000000000000000000000000b2"
const NOW = 1_800_000_000_000
const record = (over: Partial<PendingRegistrationRecord> = {}) =>
  ({
    sipaAddress: NEW,
    phase: "awaiting_deposit",
    broadcast: true,
    retries: 0,
    startTime: NOW,
    ...over,
  } as PendingRegistrationRecord)
const set = (...records: PendingRegistrationRecord[]) => ({ records, loaded: true, failed: false })
const retiredOld = record({ sipaAddress: OLD, retiredAt: NOW - 1 })
const liveOld = record({ sipaAddress: OLD })

describe("registrationDepositRead", () => {
  it.each([
    ["no deposit record", undefined, false],
    ["a missing deposit", null, false],
    ["a record not yet read", {}, false],
    ["a read balance", { observedFrom: "chain" }, true],
  ] as const)("is %s → %s", (_name, deposit, read) => {
    expect(registrationDepositRead(deposit as never)).toBe(read)
  })
})

describe("registrationDepositWatched", () => {
  it.each([
    ["an open record", record(), true],
    ["a funded record", record({ phase: "funded" }), true],
    ["a swept record", record({ phase: "funded", sweptAt: 1 }), false],
    ["a confirmed record", record({ phase: "confirmed" }), false],
    ["a retired, unswept record", record({ retiredAt: 1 }), true],
    ["a retired, recovered record", record({ retiredAt: 1, sweptAt: 2 }), false],
  ])("watches %s: %s", (_name, r, watched) => {
    expect(registrationDepositWatched(r)).toBe(watched)
  })
})

describe("depositAddressRetired", () => {
  const at = (sipaAddress: string) => ({ sipaAddress, intent: "registration" as const })
  it.each([
    ["a retired registration address", set(retiredOld), at(OLD), true],
    [
      "the address in another case",
      set(retiredOld),
      at(OLD.toUpperCase().replace("0X", "0x")),
      true,
    ],
    ["a live registration address", set(liveOld), at(OLD), false],
    ["an address no registration holds", set(retiredOld), at(NEW), false],
    ["an empty set", set(), at(OLD), false],
    ["registrations that failed to load", { ...set(retiredOld), failed: true }, at(OLD), undefined],
    ["registrations not yet loaded", { ...set(), loaded: false }, at(OLD), undefined],
    ["a plain deposit while they fail", { ...set(), failed: true }, { sipaAddress: OLD }, false],
    [
      "an add-passkey deposit",
      set(retiredOld),
      { sipaAddress: OLD, intent: "add-passkey" as const },
      false,
    ],
  ])("reads %s as %s", (_name, registrations, deposit, retired) => {
    expect(depositAddressRetired(registrations, deposit as SipaDeposit)).toBe(retired)
  })
})

describe("retiredRestart", () => {
  it.each([
    ["published", record({ broadcast: true }), "manual"],
    [
      "published by a spent predecessor",
      record({ broadcast: false, replaced: { sipaAddress: OLD, broadcastSpent: true } as never }),
      "manual",
    ],
    ["never published", record({ broadcast: false }), "plain"],
  ] as const)("names the manual sweep only once the retired address was %s", (_name, r, kind) => {
    expect(retiredRestart(r)).toBe(kind)
  })
})

describe("manualSweepLine", () => {
  const replacing = { replaced: { sipaAddress: OLD } as never }
  it.each([
    [
      "capacity holds an arrived deposit",
      { arrived: true, blocker: { kind: "capacity" } },
      set(),
      "capacity",
    ],
    [
      "a ceiling holds an arrived deposit",
      { arrived: true, blocker: { kind: "ceiling" } },
      set(),
      "tooLarge",
    ],
    [
      "the operation cap holds it",
      { arrived: true, blocker: { kind: "operation-cap" } },
      set(),
      "tooLarge",
    ],
    ["an arrived deposit is free to sweep", { arrived: true }, set(retiredOld), "sweep"],
    [
      "a blocker before any deposit",
      { arrived: false, blocker: { kind: "capacity" } },
      set(liveOld),
      "fund",
    ],
    [
      "nothing arrived at a retired address's replacement",
      { arrived: false },
      set(retiredOld),
      "fundRetired",
    ],
    ["nothing arrived at an earned replacement", { arrived: false }, set(liveOld), "fund"],
    ["the replaced address is unknown", { arrived: false }, set(), "fund"],
  ] as const)("reads %s as %s", (_name, facts, registrations, line) => {
    expect(manualSweepLine({ record: replacing, registrations, ...facts })).toBe(line)
  })

  it("names a price where nothing was replaced", () => {
    expect(manualSweepLine({ record: {}, registrations: set(retiredOld), arrived: false })).toBe(
      "fund",
    )
  })
})

describe("pendingNudges", () => {
  const late = NOW + PENDING_URGENCY_MS + 1
  const facts = (over: Partial<PendingNudgeFacts> = {}): PendingNudgeFacts => ({
    record: record(),
    openPending: true,
    custodyHeld: false,
    paylinkStashed: false,
    quoteExpired: false,
    needsRefund: false,
    replaceUnfunded: false,
    nowMs: NOW,
    ...over,
  })
  const spent = { sipaAddress: OLD, broadcastSpent: true } as never
  const unpublished = record({ broadcast: false })

  it.each([
    ["a fresh published claim", facts(), false, false],
    ["an unpublished claim", facts({ record: unpublished }), false, true],
    ["an unpublished claim past the wait", facts({ record: unpublished, nowMs: late }), true, true],
    ["a held deposit past the wait", facts({ custodyHeld: true, nowMs: late }), true, true],
    ["a published claim past the wait, nothing held", facts({ nowMs: late }), false, false],
    ["an escalated claim", facts({ record: record({ retries: 99 }) }), false, true],
    [
      "a ticket's unpublished claim",
      facts({ record: unpublished, paylinkStashed: true }),
      false,
      false,
    ],
    ["a lapsed quote", facts({ record: unpublished, quoteExpired: true }), false, false],
    ["a refund owed", facts({ record: unpublished, needsRefund: true }), false, false],
    [
      "an unfunded replacement",
      facts({ record: unpublished, replaceUnfunded: true }),
      false,
      false,
    ],
    [
      "a closed pending step",
      facts({ record: unpublished, nowMs: late, openPending: false }),
      false,
      false,
    ],
    ["no record", facts({ record: null }), false, false],
    [
      "a spent broadcast, held past the wait",
      facts({ record: record({ replaced: spent }), custodyHeld: true, nowMs: late }),
      false,
      false,
    ],
    [
      "a spent broadcast, unpublished and escalated",
      facts({ record: record({ broadcast: false, retries: 99, replaced: spent }), nowMs: late }),
      false,
      false,
    ],
  ])("reads %s: urgent %s, retry %s", (_name, f, urgent, retry) => {
    expect(pendingNudges(f)).toEqual({ urgent, retry })
  })
})
