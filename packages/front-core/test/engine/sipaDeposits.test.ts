import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { openDatabase } from "../../src/engine/database"
import { WalletError } from "../../src/engine/errors"
import { memoryBackend, type MemoryBackend } from "../../src/engine/memoryBackend"
import { decodeRecord, loadRecords } from "../../src/engine/persistentStore"
import {
  createSipaDeposits,
  KEY_SIPA_DEPOSITS,
  sipaCursorKey,
  type SipaDeposit,
  type SipaDepositFields,
} from "../../src/engine/sipaDeposits"

const NETWORK = "0x00000000000000000000000000000000000000e1"
const RECIPIENT = `0x${"2a".repeat(32)}`
const OTHER = `0x${"3b".repeat(32)}`
const A = "0x00000000000000000000000000000000000000A1" as Address
const B = "0x00000000000000000000000000000000000000b2" as Address
/** A failure text older builds saved, and a blob that does not parse. */
const LEGACY_ERROR = "sweep reverted"
const CORRUPT = "{not json"

const fields = (over: Partial<SipaDeposit> = {}): SipaDepositFields => ({
  sipaAddress: A,
  recipientL2Address: RECIPIENT,
  messageSecret: "0xsecret",
  recipientHash: "0xhash",
  recoveryAddress: "",
  l1ChainId: 1,
  networkId: NETWORK,
  amount: "0",
  tokenSymbol: "DAI",
  phase: "broadcast",
  startTime: 1,
  ...over,
})

function open(backend: MemoryBackend = memoryBackend(), account = true) {
  const db = openDatabase(backend)
  return { db, backend, store: createSipaDeposits({ db, account }) }
}

describe("createSipaDeposits migration", () => {
  it("carries every saved record forward, strips the dead fields and names a failure", async () => {
    const backend = memoryBackend()
    backend.entries.set(
      KEY_SIPA_DEPOSITS,
      JSON.stringify({
        [A.toLowerCase()]: {
          ...fields(),
          lastScannedBlock: "9",
          unresolvedSweepBlocks: ["1"],
          historyScanned: true,
          lastScanAt: 5,
          phase: "failed",
          error: LEGACY_ERROR,
        },
        [B]: { ...fields({ sipaAddress: B, recipientL2Address: OTHER }) },
      }),
    )
    const { store } = open(backend)

    const [a, b] = await loadRecords(store.view)
    expect(a).toMatchObject({
      phase: "failed",
      failure: { code: "unknown", detail: LEGACY_ERROR },
    })
    for (const dead of [
      "error",
      "lastScannedBlock",
      "unresolvedSweepBlocks",
      "historyScanned",
      "lastScanAt",
    ])
      expect(a).not.toHaveProperty(dead)
    expect(b?.sipaAddress).toBe(B)
    expect((await store.byRecipient(OTHER)).map((r) => r.sipaAddress)).toEqual([B])
    // The blob stays for a rollback, and nothing writes it again.
    expect(backend.entries.has(KEY_SIPA_DEPOSITS)).toBe(true)
  })

  it("skips a record that is not one and keeps the rest", async () => {
    const backend = memoryBackend()
    backend.entries.set(
      KEY_SIPA_DEPOSITS,
      JSON.stringify({ broken: { phase: 3 }, list: [1], [A]: fields() }),
    )
    const { store } = open(backend)

    expect((await loadRecords(store.view)).map((r) => r.sipaAddress)).toEqual([A])
  })

  it("opens empty over a blob that does not parse, and keeps the blob", async () => {
    const backend = memoryBackend()
    backend.entries.set(KEY_SIPA_DEPOSITS, CORRUPT)
    const { store } = open(backend)

    expect(await loadRecords(store.view)).toEqual([])
    expect(backend.entries.get(KEY_SIPA_DEPOSITS)).toBe(CORRUPT)
  })

  it("drops the legacy cursors: the first pass reads every history once", async () => {
    const backend = memoryBackend()
    backend.entries.set(`@obsidion/sipa-deposits/observed-through/${A}/${RECIPIENT}`, "100")
    const { db, store } = open(backend)
    await store.ready

    expect(await db.get(sipaCursorKey(A, RECIPIENT))).toBeUndefined()
  })
})

describe("createSipaDeposits", () => {
  it("commits a pass's records and its cursor together, or neither", async () => {
    const { db, backend, store } = open()
    await store.ready
    const pass = () =>
      db.write(async (w) => {
        await store.applyAll([[A, { type: "discovered", fields: fields() }]], w)
        w.put(sipaCursorKey(A, RECIPIENT), "42")
      })

    backend.failing.commits = true
    await expect(pass()).rejects.toThrow()
    expect(await store.get(A)).toBeUndefined()
    expect(await db.get(sipaCursorKey(A, RECIPIENT))).toBeUndefined()

    backend.failing.commits = false
    await pass()
    expect(await store.get(A)).toMatchObject({ networkId: NETWORK })
    expect(await db.get(sipaCursorKey(A, RECIPIENT))).toBe("42")
  })

  it("reports a failed load as failed, never as empty", async () => {
    const backend = memoryBackend()
    backend.entries.set(`acct/sipaDeposits/${A.toLowerCase()}`, JSON.stringify(fields()))
    backend.failing.reads = true
    const { store } = open(backend)
    const seen: { loaded: boolean; failed: boolean }[] = []
    store.view.subscribe(() => seen.push(store.view.get()))

    await expect(loadRecords(store.view)).rejects.toBeInstanceOf(WalletError)
    expect(store.view.get()).toMatchObject({ records: [], failed: true })
    expect(seen.every((s) => !(s.loaded && !s.failed))).toBe(true)
  })

  it("serves a watcher that subscribed before the records arrived", async () => {
    const backend = memoryBackend()
    backend.entries.set(`acct/sipaDeposits/${A.toLowerCase()}`, JSON.stringify(fields()))
    const { store } = open(backend)
    const views: string[][] = []
    store.view.subscribe(() => views.push(store.view.get().records.map((r) => r.sipaAddress)))
    expect(store.view.get()).toMatchObject({ records: [], loaded: false })

    await store.ready
    await loadRecords(store.view)
    await store.apply(B, { type: "discovered", fields: fields({ sipaAddress: B }) })

    expect(views.at(-1)).toEqual([A, B])
    expect(views.some((v) => v.length === 0)).toBe(false)
  })

  it("takes a registration seed only in an account's namespace", async () => {
    const { store } = open(memoryBackend(), false)

    await expect(store.apply(A, { type: "seeded", fields: fields() })).rejects.toMatchObject({
      code: "wallet.notReady",
    })
    expect(await loadRecords(store.view)).toEqual([])
    // A visitor's own deposits still file.
    expect(await store.apply(A, { type: "discovered", fields: fields() })).toMatchObject({
      sipaAddress: A,
    })
  })

  it("saves a record whole, keyed by its lowercase address, and adopts a record once", async () => {
    const { backend, store } = open()
    expect(await store.adopt(fields())).toBe(true)
    expect(await store.adopt(fields({ amount: "9" }))).toBe(false)

    const raw = backend.entries.get(`acct/sipaDeposits/${A.toLowerCase()}`)!
    expect(decodeRecord(raw)).toMatchObject({ sipaAddress: A, amount: "0" })
    expect(await store.get(A.toLowerCase())).toMatchObject({ amount: "0" })
  })

  it("removes a misfiled record with its index entry", async () => {
    const { backend, store } = open()
    await store.adopt(fields({ intent: "registration", replayed: true }))

    await store.apply(A, { type: "misfiled" })

    expect(await store.get(A)).toBeUndefined()
    expect(await store.byRecipient(RECIPIENT)).toEqual([])
    expect([...backend.entries.keys()].filter((k) => k.includes(A.toLowerCase()))).toEqual([])
  })

  it("stamps the sweep rows of version 1 records alone", async () => {
    const { store } = open()
    await store.adopt(
      fields({ version: 1, sweeps: [{ inboxIndex: "1", sweepTxHash: "0x1", netAmount: "1" }] }),
    )
    await store.adopt(fields({ sipaAddress: B, version: 2 }))
    const pinned = {
      portal: A,
      l2Token: "0xl2",
      token: { address: A, symbol: "DAI", decimals: 18 },
    }

    const stamped = await store.stampSweepRows(NETWORK, pinned)

    expect(stamped.map((r) => r.sipaAddress)).toEqual([A])
    expect(await store.stampSweepRows(NETWORK, pinned)).toEqual([])
  })
})
