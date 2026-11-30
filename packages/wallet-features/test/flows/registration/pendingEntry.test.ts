// The pending entry over a retired record waits for the address's balance before it replaces it.
import { describe, expect, it } from "vitest"
import {
  memoryStore,
  type PendingRegistrationRecord,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { pendingEntry, type EntryReads } from "../../../src/flows/registration/registrationTasks"
import type { AdmissionRules } from "../../../src/registration/admission"

const SIPA = "0x00000000000000000000000000000000000000c3"
const NOW = 1_800_000_000_000
const record = {
  sipaAddress: SIPA,
  tag: "alice",
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: NOW,
  retiredAt: NOW,
} as PendingRegistrationRecord
const unused = () => {
  throw new Error("nothing here converts units")
}
const rules: AdmissionRules = {
  askedTotal: () => 10n,
  askOverrideName: (kind) => kind,
  registrationFloor: ({ min, fee }) => min + fee,
  parseUnits: unused,
  formatUnits: unused,
}
const unread = memoryStore({ status: "idle" }).readonly
const reads = (...deposits: SipaDeposit[]) =>
  ({
    sipaDeposits: {
      view: memoryStore({ records: deposits, loaded: true, failed: false }).readonly,
    },
    withdrawals: { list: memoryStore({ records: [], hydrated: true }).readonly },
    sweepFee: unread,
    registrationSchedule: unread,
    registrationRecovery: { refunded: () => false },
  } as unknown as EntryReads)
const deposit = (over: Partial<SipaDeposit> = {}) =>
  ({ sipaAddress: SIPA, phase: "resolved", startTime: NOW, ...over } as SipaDeposit)

describe("the pending entry of a retired address", () => {
  it.each([
    ["no deposit record", reads(), "unread", false],
    ["a deposit record not read yet", reads(deposit()), "unread", false],
    ["a read, empty address", reads(deposit({ observedFrom: "100" })), "nothing sent", true],
  ] as const)("over %s says %s and replaces: %s", (_name, own, holds, replace) => {
    const entry = pendingEntry(rules, own, record, NOW, () => false)
    expect(entry.retiredHolds).toBe(holds)
    expect(entry.replaceUnfunded).toBe(replace)
  })
})
