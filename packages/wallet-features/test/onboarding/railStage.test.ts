// The secure-name notice's read of the open registration's deposit on the rail.
import { describe, expect, it } from "vitest"
import {
  STUCK_SWEEP_MS,
  type PendingRegistrationRecord,
  type RegistrationStage,
  type SipaDeposit,
  type SipaProcessingState,
} from "@obsidion/front-core/headless"
import {
  cardNotice,
  railStage,
  registrationSweepManualOnly,
} from "../../src/onboarding/SecureNameNoticeCard/railStage"

const SIPA = "0x00000000000000000000000000000000000000c3"
const record = { sipaAddress: SIPA } as PendingRegistrationRecord
const NOW = 1_800_000_000_000
const deposit = (over: Partial<SipaDeposit> = {}) =>
  ({ sipaAddress: SIPA, phase: "funded", startTime: NOW, ...over } as SipaDeposit)
const deposits = (...records: SipaDeposit[]) => ({ records, loaded: true, failed: false })
const capacity: SipaProcessingState = { reason: { kind: "capacity" } as never }
const none = () => undefined

describe("the rail stage", () => {
  it("is empty without a record, and without the record's deposit", () => {
    expect(railStage(null, deposits(deposit()), none, NOW).deposit).toBeNull()
    const other = deposit({ sipaAddress: "0x00000000000000000000000000000000000000ee" })
    expect(railStage(record, deposits(other), none, NOW).deposit).toBeNull()
  })

  it("names the reason a waiting sweep states, and none it keeps to itself", () => {
    const at = deposits(deposit())
    expect(railStage(record, at, () => capacity, NOW).shown).toBe(capacity)
    const quiet: SipaProcessingState = { reason: { kind: "unavailable" } as never }
    expect(railStage(record, at, () => quiet, NOW).shown).toBeUndefined()
  })

  it("reads the processing state of the record's own address", () => {
    const asked: string[] = []
    railStage(record, deposits(deposit()), (sipa) => void asked.push(sipa), NOW)
    expect(asked).toEqual([SIPA])
  })
})

describe("the wait", () => {
  const at = (over: Partial<SipaDeposit>, state?: SipaProcessingState) =>
    railStage(record, deposits(deposit(over)), () => state, NOW)

  it("has no known end under a stated reason or a stuck sweep", () => {
    expect(at({}, capacity).openEnded).toBe(true)
    expect(at({}).openEnded).toBe(false)
    expect(at({ phase: "sweeping", startTime: NOW - STUCK_SWEEP_MS }).openEnded).toBe(true)
    expect(railStage(null, deposits(), none, NOW).openEnded).toBe(false)
  })

  it("turns stuck at a sweep's deadline on the clock it is given, and only for a sweep under way", () => {
    for (const phase of ["sweeping", "broadcast"] as const) {
      expect(at({ phase, startTime: NOW - STUCK_SWEEP_MS + 1 }).openEnded).toBe(false)
      expect(at({ phase, startTime: NOW - STUCK_SWEEP_MS }).openEnded).toBe(true)
    }
    expect(at({ startTime: NOW - STUCK_SWEEP_MS }).openEnded).toBe(false)
  })
})

describe("registrationSweepManualOnly", () => {
  const spent = { sipaAddress: "0x1", refunded: false, broadcastSpent: true }
  const open = { phase: "funded", sweptAt: undefined, sweepTxHash: undefined } as const
  it.each([
    ["a funded replacement after a spent broadcast", { ...open, replaced: spent }, true],
    ["an unfunded one", { ...open, phase: "awaiting_deposit", replaced: spent }, true],
    ["a record that replaced nothing", { ...open }, false],
    [
      "a replacement that kept the broadcast",
      { ...open, replaced: { ...spent, broadcastSpent: false } },
      false,
    ],
    ["one whose sweep was sent", { ...open, replaced: spent, sweepTxHash: "0x2" }, false],
    ["one already swept", { ...open, replaced: spent, sweptAt: 1 }, false],
    ["one a redeploy retired", { ...open, replaced: spent, retiredAt: 1 }, false],
    ["a confirmed one", { ...open, phase: "confirmed", replaced: spent }, false],
  ] as const)("reads %s as %s", (_name, r, manual) => {
    expect(registrationSweepManualOnly(r as never)).toBe(manual)
  })
})

describe("the card's notice", () => {
  const spent = { sipaAddress: "0x1", refunded: false, broadcastSpent: true }
  const at = (over: Partial<PendingRegistrationRecord> = {}) =>
    ({ sipaAddress: SIPA, phase: "funded", ...over } as PendingRegistrationRecord)
  const manual = at({ replaced: spent })
  it.each([
    ["a retired address", at({ retiredAt: 1 }), "reserved", deposits(), "retired"],
    [
      "a retired address holding a deposit",
      at({ retiredAt: 1, replaced: spent }),
      "received",
      deposits(deposit()),
      "retired",
    ],
    ["a manual-only deposit in", manual, "received", deposits(deposit()), "manualSweep"],
    ["a manual-only deposit on its way", manual, "funding", deposits(deposit()), "manualSweep"],
    ["a manual-only sweep under way", manual, "sweeping", deposits(deposit()), "manualSweep"],
    ["a manual-only address still owed", manual, "reserved", deposits(deposit()), null],
    ["a manual-only stage with no deposit read", manual, "received", deposits(), null],
    ["a deposit the relayer sweeps", at(), "received", deposits(deposit()), null],
    ["a registered name", manual, "registered", deposits(deposit()), null],
  ] as const)("reads %s as %s", (_name, r, stage, held, notice) => {
    expect(cardNotice(r, stage as RegistrationStage, held)).toBe(notice)
  })
})
