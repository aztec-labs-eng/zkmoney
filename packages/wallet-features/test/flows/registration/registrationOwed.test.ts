/** The owed deposit, kept current: false while the registrations are unread or unreadable, never a throw. */
import { expect, it } from "vitest"
import { memoryStore } from "@obsidion/front-core/headless"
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
