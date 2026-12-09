/**
 * The owed deposit, kept current: false while the registrations are unread or unreadable, never a
 * throw, and it follows each **Store** it reads.
 */
import { expect, it } from "vitest"
import {
  memoryStore,
  type FundingBurn,
  type Loaded,
  type PendingRegistrationRecord,
  type RecordSet,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import {
  registrationOwed,
  type OpenRegistrationReads,
} from "../../../src/flows/registration/openRegistration"

const reads = (registrations: { loaded: boolean; failed: boolean }) =>
  ({
    identity: memoryStore({
      value: { handle: "river", address: "0xriver", claimedAt: 0 },
      loaded: true,
      failed: false,
    }).readonly,
    registrations: { view: memoryStore({ records: [], ...registrations }).readonly },
    sipaDeposits: { view: memoryStore({ records: [], loaded: true, failed: false }).readonly },
    withdrawals: { list: memoryStore({ records: [], hydrated: true }).readonly },
  } as unknown as OpenRegistrationReads)

it.each([
  ["before the registrations load", { loaded: false, failed: false }],
  ["while the registrations can't be read", { loaded: false, failed: true }],
])("owes no deposit %s, read or subscribed to", (_, registrations) => {
  const owed = registrationOwed(reads(registrations))
  const stop = owed.subscribe(() => {})
  expect(owed.get()).toBe(false)
  stop()
})

it("follows the identity, the registrations, the deposits and the withdrawals", () => {
  const river = {
    value: { handle: "river", address: "0xriver", claimedAt: 0 },
    loaded: true,
    failed: false,
  }
  const record = {
    tag: "river",
    l2Address: "0xriver",
    account: "0xaccount",
    sipaAddress: "0xsipa",
    phase: "awaiting_deposit",
    startTime: 1,
  } as unknown as PendingRegistrationRecord
  const identity = memoryStore<unknown>(river)
  const registrations = memoryStore({ records: [record], loaded: true, failed: false })
  const deposits = memoryStore<RecordSet<SipaDeposit>>({ records: [], loaded: true, failed: false })
  const list = memoryStore<Loaded<FundingBurn>>({ records: [], hydrated: true })
  const owed = registrationOwed({
    identity: identity.readonly,
    registrations: { view: registrations.readonly },
    sipaDeposits: { view: deposits.readonly },
    withdrawals: { list: list.readonly },
  } as unknown as OpenRegistrationReads)
  const stop = owed.subscribe(() => {})

  expect(owed.get()).toBe(true)
  list.set({ records: [{ recipient: "0xsipa", phase: "sent" }], hydrated: true })
  expect(owed.get()).toBe(false)
  list.set({ records: [], hydrated: true })
  deposits.set({
    records: [{ sipaAddress: "0xsipa", phase: "funded" } as unknown as SipaDeposit],
    loaded: true,
    failed: false,
  })
  expect(owed.get()).toBe(false)
  deposits.set({ records: [], loaded: false, failed: false })
  expect(owed.get()).toBe(false)
  deposits.set({ records: [], loaded: true, failed: false })
  identity.set({ value: null, loaded: true, failed: false })
  expect(owed.get()).toBe(false)
  identity.set(river)
  expect(owed.get()).toBe(true)
  registrations.set({ records: [], loaded: true, failed: false })
  expect(owed.get()).toBe(false)
  stop()
})
