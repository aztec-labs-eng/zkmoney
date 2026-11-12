// @vitest-environment node
import { describe, expect, it } from "vitest"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { loadRecords } from "../../src/engine/persistentStore"
import {
  createPeerCashOuts,
  peerCashOutTransition,
  type PeerCashOut,
} from "../../src/engine/peerCashOuts"

const SALE = { platform: "revolut", currency: "EUR", payee: "alice", amount: "20000000" }
const addressOf = async (index: number) => `0x${index}`
const RECORD: PeerCashOut = { ...SALE, index: 0, createdAt: 1 }

const open = (entries = new Map<string, string>()) =>
  createPeerCashOuts({ db: openDatabase(memoryBackend(entries)).scoped("t."), now: () => 7 })

describe("peerCashOutTransition", () => {
  it("takes no event once listed, so Peer's order alone holds the state", () => {
    const listed = { ...RECORD, depositId: "0xescrow_1" }
    expect(peerCashOutTransition(listed, { type: "listed", depositId: "0xescrow_2" })).toBe(
      undefined,
    )
    expect(
      peerCashOutTransition(listed, { type: "failed", failure: { code: "peerCash.failed" } }),
    ).toBe(undefined)
  })

  it("clears a failure once a later step succeeds", () => {
    const failed = { ...RECORD, failure: { code: "peerCash.failed" as const } }
    expect(peerCashOutTransition(failed, { type: "bridged", requestId: "r" })).toEqual({
      ...RECORD,
      relayRequestId: "r",
    })
  })
})

describe("createPeerCashOuts", () => {
  it("gives each new cash-out the next index, and keeps it after a reopen", async () => {
    const entries = new Map<string, string>()
    const store = open(entries)
    expect((await store.create(SALE, addressOf)).index).toBe(0)
    expect((await store.create(SALE, addressOf)).index).toBe(1)
    const reopened = open(entries)
    expect((await reopened.create(SALE, addressOf)).index).toBe(2)
    expect((await loadRecords(reopened.view)).map((r) => r.index)).toEqual([0, 1, 2])
  })

  it("lists as unlisted only the cash-outs with no Peer order", async () => {
    const store = open()
    await store.create(SALE, addressOf)
    await store.create(SALE, addressOf)
    await store.apply(0, { type: "listed", depositId: "0xescrow_1" })
    await loadRecords(store.view)
    expect(store.unlisted.get().map((r) => r.index)).toEqual([1])
  })
})
