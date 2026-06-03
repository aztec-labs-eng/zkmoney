import { beforeEach, describe, expect, it } from "vitest"
import type { Address, Hash } from "viem"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import type {
  WithdrawalPhase,
  WithdrawalRecord,
} from "../../../src/core/services/bridge/types"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"

const VALID_RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const VALID_TX = ("0x" + "11".repeat(32)) as Hash

type OverrideableFields = Partial<Omit<WithdrawalRecord, "phase">> & {
  phase?: WithdrawalPhase
}

function makeRecord(overrides: OverrideableFields = {}): WithdrawalRecord {
  return {
    localId: "local-1",
    recipient: VALID_RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1.0",
    tokenSymbol: "USDC",
    phase: "done",
    startTime: 1_700_000_000_000,
    ...overrides,
  }
}

async function newStore(): Promise<WithdrawalStorage> {
  resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  const adapter = new InMemoryStorageAdapter()
  const store = WithdrawalStorage.get(adapter)
  await store.load()
  return store
}

describe("WithdrawalStorage import surface", () => {
  beforeEach(() => {
    resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  })

  describe("insertIfAbsent", () => {
    it("inserts into an empty store and reports it inserted", async () => {
      const store = await newStore()

      const inserted = await store.insertIfAbsent(makeRecord())

      expect(inserted).toBe(true)
      const record = store.get("local-1")
      expect(record).not.toBeNull()
      expect(record?.phase).toBe("done")
      expect(record?.amount).toBe("1.0")
    })

    it("indexes the l2TxHash so the inserted record is fetchable by hash", async () => {
      const store = await newStore()

      await store.insertIfAbsent(makeRecord({ l2TxHash: VALID_TX }))

      const byHash = store.getByL2TxHash(VALID_TX)
      expect(byHash).not.toBeNull()
      expect(byHash).toBe(store.get("local-1"))
    })

    it("does not overwrite an existing record's fields (skip-if-present)", async () => {
      const store = await newStore()
      await store.insertIfAbsent(makeRecord({ amount: "1.0", phase: "done" }))

      // Same localId, different field values — must be skipped, not merged.
      const inserted = await store.insertIfAbsent(
        makeRecord({ amount: "999.9", tokenSymbol: "XXX", phase: "failed" }),
      )

      expect(inserted).toBe(false)
      const record = store.get("local-1")
      expect(record?.amount).toBe("1.0")
      expect(record?.tokenSymbol).toBe("USDC")
      expect(record?.phase).toBe("done")
    })

    it("re-inserting the same record is an idempotent no-op", async () => {
      const store = await newStore()
      const record = makeRecord()

      const first = await store.insertIfAbsent(record)
      const second = await store.insertIfAbsent(record)

      expect(first).toBe(true)
      expect(second).toBe(false)
      expect(store.list()).toHaveLength(1)
    })

    it("keys by the lowercased localId when the caller passes mixed case", async () => {
      const store = await newStore()

      const first = await store.insertIfAbsent(makeRecord({ localId: "Mixed-Case-Id" }))
      // Lowercased variant collides with the same key — skipped.
      const second = await store.insertIfAbsent(
        makeRecord({ localId: "mixed-case-id", amount: "999.9" }),
      )

      expect(first).toBe(true)
      expect(second).toBe(false)
      expect(store.get("MIXED-case-id")?.amount).toBe("1.0")
    })
  })

  describe("listTerminal", () => {
    it("returns only terminal-phase records", async () => {
      const store = await newStore()
      await store.insertIfAbsent(makeRecord({ localId: "a", phase: "done" }))
      await store.insertIfAbsent(makeRecord({ localId: "b", phase: "awaiting_proven" }))

      const terminal = store.listTerminal()

      expect(terminal).toHaveLength(1)
      expect(terminal[0]?.localId).toBe("a")
      expect(terminal[0]?.phase).toBe("done")
    })

    it("includes done and failed records", async () => {
      const store = await newStore()
      await store.insertIfAbsent(makeRecord({ localId: "a", phase: "done" }))
      await store.insertIfAbsent(makeRecord({ localId: "b", phase: "failed" }))

      expect(store.listTerminal().map((r) => r.phase).sort()).toEqual(["done", "failed"])
    })

    it("excludes in-flight phases such as awaiting_proven", async () => {
      const store = await newStore()
      await store.insertIfAbsent(makeRecord({ localId: "a", phase: "awaiting_proven" }))
      await store.insertIfAbsent(makeRecord({ localId: "b", phase: "submitting" }))

      expect(store.listTerminal()).toEqual([])
    })
  })
})
