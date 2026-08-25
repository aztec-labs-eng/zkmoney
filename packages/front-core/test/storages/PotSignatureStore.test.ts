import { describe, expect, it } from "vitest"
import { PotSignatureStore, type PotSignatureRow } from "../../src/index.js"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const POT = "0x" + "AB".repeat(32)

function row(overrides: Partial<PotSignatureRow> = {}): PotSignatureRow {
  return {
    proposalHash: "0x" + "11".repeat(32),
    amountsAtomic: ["100", "400"],
    memberIndex: 0,
    pubkey: "0x" + "22".repeat(64),
    signature: "0x" + "33".repeat(64),
    receivedAt: 1_700_000_000_000,
    ...overrides,
  }
}

describe("PotSignatureStore", () => {
  it("keys rows per pot, case-insensitively", async () => {
    const store = new PotSignatureStore(new InMemoryStorageAdapter())
    await store.addIfAbsent(POT, row())
    expect(await store.list(POT.toLowerCase())).toHaveLength(1)
    expect(await store.list("0x" + "cd".repeat(32))).toHaveLength(0)
  })

  it("dedupes on (proposalHash, memberIndex) and keeps distinct slots and proposals", async () => {
    const store = new PotSignatureStore(new InMemoryStorageAdapter())
    expect(await store.addIfAbsent(POT, row())).toEqual({ inserted: true })
    expect(await store.addIfAbsent(POT, row({ signature: "0x" + "44".repeat(64) }))).toEqual({
      inserted: false,
    })
    expect(await store.addIfAbsent(POT, row({ memberIndex: 1 }))).toEqual({ inserted: true })
    expect(await store.addIfAbsent(POT, row({ proposalHash: "0x" + "55".repeat(32) }))).toEqual({
      inserted: true,
    })
    expect(await store.list(POT)).toHaveLength(3)
  })

  it("notifies subscribers with the pot address on every write and on clear", async () => {
    const store = new PotSignatureStore(new InMemoryStorageAdapter())
    const seen: string[] = []
    const unsubscribe = store.subscribe((pot) => seen.push(pot))
    await store.addIfAbsent(POT, row())
    await store.addIfAbsent(POT, row())
    await store.clear(POT)
    unsubscribe()
    await store.addIfAbsent(POT, row())
    expect(seen).toEqual([POT.toLowerCase(), POT.toLowerCase()])
    expect(await store.list(POT)).toHaveLength(1)
  })

  it("round-trips a group proposal's salt", async () => {
    const store = new PotSignatureStore(new InMemoryStorageAdapter())
    const salt = "0x" + "5a".repeat(32)
    await store.addIfAbsent(POT, row({ salt }))
    expect((await store.list(POT))[0].salt).toBe(salt)
  })

  it("reads malformed storage as empty", async () => {
    const adapter = new InMemoryStorageAdapter()
    await adapter.setItem("obsidion.pot-signatures.v1:" + POT.toLowerCase(), "{nope")
    expect(await new PotSignatureStore(adapter).list(POT)).toEqual([])
  })
})
