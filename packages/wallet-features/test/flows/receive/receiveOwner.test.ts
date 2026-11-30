/** Whom Receive's code is for: no one until the registrations load, or while they can't be read. */
import { expect, it } from "vitest"
import {
  memoryStore,
  type Page,
  type PendingRegistrationRecord,
  type RecordSet,
} from "@obsidion/front-core/headless"
import { receiveOwner } from "../../../src/flows/receive/walletCodeDeps"
import type { OpenRegistrationReads } from "../../../src/flows/registration/openRegistration"

it("holds the owner while the registrations can't be read, and a later load releases it", () => {
  const registrations = memoryStore<RecordSet<PendingRegistrationRecord>>({
    records: [],
    loaded: false,
    failed: false,
  })
  const reads = {
    identity: memoryStore({
      value: { handle: "river", address: "0xriver", claimedAt: 0 },
      loaded: true,
      failed: false,
    }).readonly,
    registrations: { view: registrations.readonly },
    sipaDeposits: { view: memoryStore({ records: [], loaded: true, failed: false }).readonly },
    withdrawals: { list: memoryStore({ records: [], hydrated: true }).readonly },
  } as unknown as OpenRegistrationReads
  const networkId = memoryStore("0xnet").readonly as unknown as Page["networkId"]
  const owner = receiveOwner(reads, networkId)
  const stop = owner.subscribe(() => {})

  expect(owner.get()).toBeNull()
  registrations.set({ records: [], loaded: false, failed: true })
  expect(owner.get()).toBeNull()
  registrations.set({ records: [], loaded: true, failed: false })
  expect(owner.get()).toEqual({ tag: "river", networkId: "0xnet", requester: "0xriver" })
  registrations.set({ records: [], loaded: true, failed: true })
  expect(owner.get()).toBeNull()
  stop()
})
