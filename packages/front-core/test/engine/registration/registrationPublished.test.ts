// @vitest-environment node
/** The landed broadcast the Store files for an address that another build or browser published. */
import { describe, expect, it } from "vitest"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { encodeRecord } from "../../../src/engine/store/persistentStore"
import type { PendingRegistrationRecord } from "../../../src/engine/registration/registrationRecord"
import type { SipaDeposit } from "../../../src/engine/deposits/sipaDeposits"
import { KEY_SIPA_DEPOSITS } from "../../../src/storageMigrations/sipaDeposits"
import { ACCOUNT, legacyRecord, NS, open, OPEN, owed, seed } from "./savedRegistrations"

const job = { kind: "registration", source: { type: "registration", account: ACCOUNT } }

describe("an open address an older build published", () => {
  const VERSION = `${NS}acct/meta/registrations`
  /** A store an older build saved at version 1. */
  const saved = (backend: MemoryBackend, [record]: readonly PendingRegistrationRecord[]) => {
    backend.entries.set(VERSION, "1")
    backend.entries.set(`${NS}acct/registrations/${OPEN.toLowerCase()}`, encodeRecord(record))
  }

  it.each([
    ["the blob", seed],
    ["a store saved at version 1", saved],
  ])("from %s", async (_, save) => {
    const backend = memoryBackend()
    save(backend, [legacyRecord({ broadcast: true })])
    const { store, deposits } = open(backend)
    await store.ready

    expect(await owed(deposits, OPEN)).toMatchObject({ ...job, state: "landed" })
    expect(backend.entries.get(VERSION)).toBe("2")
  })

  it.each([
    ["a closed record", { broadcast: true, phase: "confirmed", endTime: 1 }],
    // A version 1 build owed a confirmed tag's broadcast itself: one it dropped stays dropped.
    ["an address no broadcast published", { tagConfirmed: true }],
  ])("and none for %s", async (_, over) => {
    const backend = memoryBackend()
    saved(backend, [legacyRecord(over as Partial<PendingRegistrationRecord>)])
    const { store, deposits } = open(backend)
    await store.ready

    expect(await owed(deposits, OPEN)).toBeUndefined()
  })

  it("and leaves a broadcast the address already has as it is", async () => {
    const backend = memoryBackend()
    saved(backend, [legacyRecord({ broadcast: true })])
    const deposit = { sipaAddress: OPEN, phase: "broadcast", startTime: 1 } as SipaDeposit
    const queued = { ...job, state: "queued", createdAt: 1, failures: 2 }
    backend.entries.set(
      NS + KEY_SIPA_DEPOSITS,
      JSON.stringify({ [OPEN.toLowerCase()]: { ...deposit, broadcast: queued } }),
    )
    const { store, deposits } = open(backend)
    await store.ready

    expect(await owed(deposits, OPEN)).toMatchObject({ state: "queued", failures: 2 })
  })
})

describe("a registration restored from its account record", () => {
  const { phase, broadcast, retries, startTime, ...record } = legacyRecord()
  void [phase, broadcast, retries, startTime]
  const restored = { type: "restored", record } as const

  it("holds both its record and the landed broadcast on a page that ends at its first commit", async () => {
    const backend = memoryBackend()
    const { store } = open(backend)
    await store.ready
    const { apply } = backend
    backend.apply = async (ops) => {
      await apply(ops)
      backend.apply = () => Promise.reject(new Error("the page ended"))
    }

    await store.restore(restored)
    backend.apply = apply
    const reopened = open(backend)
    expect(await reopened.byAddress(OPEN)).toMatchObject({ broadcast: true, tagConfirmed: true })
    expect(await owed(reopened.deposits, OPEN)).toMatchObject({ ...job, state: "landed" })
  })

  it("leaves an address this browser holds a record at as it is", async () => {
    const backend = memoryBackend()
    seed(backend, [legacyRecord({ phase: "failed_terminal", endTime: 1 })])
    const { store, deposits } = open(backend)

    expect(await store.restore(restored)).toBeUndefined()
    expect(await owed(deposits, OPEN)).toBeUndefined()
  })
})
