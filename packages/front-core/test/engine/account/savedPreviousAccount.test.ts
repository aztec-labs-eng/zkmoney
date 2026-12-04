import { describe, expect, it, vi } from "vitest"
import { openDatabase } from "../../../src/engine/store/database"
import { WalletError } from "../../../src/engine/errors"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { createSavedPreviousAccount } from "../../../src/engine/account/savedPreviousAccount"
import { createOperations } from "../../../src/engine/operations/operations"
import { encodeRecord, loadRecords } from "../../../src/engine/store/persistentStore"
import type { Database } from "../../../src/engine/store/database"

const PREVIOUS = `0x${"0d".repeat(32)}`
const OTHER = `0x${"0c".repeat(32)}`
const move = (operationId: string) => ({
  destination: `0x${"0e".repeat(32)}`,
  operationId,
  expiresAtMs: 1_000,
  amount: 10n ** 18n,
})
const KEY = "acct/previousAccount/previous"

/** The store over `db`, opened after its session's Operations as the session opens it. */
const open = (db: Database) => {
  const operations = createOperations({ db, now: () => 0 })
  return { operations, saved: createSavedPreviousAccount({ db, operations }) }
}
const opened = (backend: ReturnType<typeof memoryBackend>) => open(openDatabase(backend)).saved

/** The address a session opened on `backend` reads once its load lands. */
async function reopened(backend: ReturnType<typeof memoryBackend>) {
  const { address } = opened(backend)
  const off = address.subscribe(() => {})
  await vi.waitFor(() => expect(address.get()).not.toBeUndefined())
  off()
  return address.get()
}

describe("createSavedPreviousAccount", () => {
  it("keeps the found address for the next session, and forgets it when told", async () => {
    const backend = memoryBackend()
    const saved = opened(backend)
    const off = saved.address.subscribe(() => {})
    await saved.save(PREVIOUS)
    expect(await reopened(backend)).toBe(PREVIOUS)
    await vi.waitFor(() => expect(saved.address.get()).toBe(PREVIOUS))

    await saved.save(undefined)
    await vi.waitFor(() => expect(saved.address.get()).toBeUndefined())
    off()
  })

  it("keeps the chunk in flight across a reopen, clears it only by its Operation, and drops it for a new address", async () => {
    const backend = memoryBackend()
    await opened(backend).saveMove(PREVIOUS, move("send-1"))
    const saved = opened(backend)
    expect(await saved.move(PREVIOUS)).toEqual(move("send-1"))
    expect(await saved.move(OTHER)).toBeUndefined()

    await saved.clearMove(PREVIOUS, "send-2")
    expect(await saved.move(PREVIOUS)).toEqual(move("send-1"))
    await saved.save(PREVIOUS)
    expect(await saved.move(PREVIOUS)).toEqual(move("send-1"))

    await saved.save(OTHER)
    expect(await saved.move(PREVIOUS)).toBeUndefined()
    await saved.saveMove(OTHER, move("send-3"))
    await saved.clearMove(OTHER, "send-3")
    expect(await saved.move(OTHER)).toBeUndefined()
  })

  it("fails every read and write while a saved chunk does not read, and keeps its bytes", async () => {
    const backend = memoryBackend()
    await opened(backend).saveMove(PREVIOUS, move("send-1"))
    // A chunk as version 1 saved it, by its hash: version 2 reads only its Operation.
    const { operationId: _operationId, ...kept } = move("send-1")
    const raw = encodeRecord({
      id: "previous",
      address: PREVIOUS,
      move: { ...kept, txHash: "0x01" },
    })
    backend.entries.set(KEY, raw)
    const saved = opened(backend)
    await expect(saved.move(PREVIOUS)).rejects.toBeInstanceOf(WalletError)
    await expect(saved.saveMove(PREVIOUS, move("send-2"))).rejects.toBeInstanceOf(WalletError)
    expect(backend.entries.get(KEY)).toBe(raw)
  })
})

describe("the previous account's version 1", () => {
  /** A version 1 store holding `saved`. */
  const v1 = (saved: object) =>
    memoryBackend(
      new Map([
        ["acct/meta/previousAccount", "1"],
        [KEY, encodeRecord({ id: "previous", address: PREVIOUS, ...saved })],
      ]),
    )

  it("names a chunk's Operation in place of its hash, and leaves that Operation sent for the chain", async () => {
    const { operationId: _operationId, ...kept } = move("send-1")
    const backend = v1({ move: { ...kept, txHash: "0x01" } })
    const { saved, operations } = open(openDatabase(backend))
    expect(await saved.move(PREVIOUS)).toEqual(move("legacy-0x01"))
    expect(await loadRecords(operations.view)).toEqual([
      {
        operationId: "legacy-0x01",
        flow: "backup-move",
        summary: "",
        background: true,
        state: "sent",
        startedAt: 1_000 - 86_400_000,
        txHash: "0x01",
      },
    ])
  })

  it("keeps an address with no chunk in flight as it was", async () => {
    const { saved, operations } = open(openDatabase(v1({})))
    expect(await saved.move(PREVIOUS)).toBeUndefined()
    expect(await loadRecords(operations.view)).toEqual([])
  })

  it("leaves a chunk that does not read as saved, writing no Operation, so its reads still fail", async () => {
    const backend = v1({ move: { txHash: "0x01" } })
    const raw = backend.entries.get(KEY)
    const { saved, operations } = open(openDatabase(backend))
    await expect(saved.move(PREVIOUS)).rejects.toBeInstanceOf(WalletError)
    expect(backend.entries.get(KEY)).toBe(raw)
    expect(await loadRecords(operations.view)).toEqual([])
  })
})
