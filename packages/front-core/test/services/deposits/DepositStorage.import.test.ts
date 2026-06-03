import { beforeEach, describe, expect, it } from "vitest"
import type { Address, Hash } from "viem"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import {
  DepositStorage,
  type DepositRecord,
} from "../../../src/core/services/deposits/DepositStorage"

const DEPOSIT_ADDR = "0xabcdef0123456789abcdef0123456789abcdef01" as Address
const OTHER_ADDR = "0x2222222222222222222222222222222222222222" as Address
const L1_TX_HASH = ("0x" + "ab".repeat(32)) as Hash
const WALLET_ADDR = "0x1111111111111111111111111111111111111111"

function makeRecord(overrides: Partial<DepositRecord> = {}): DepositRecord {
  return {
    depositAddress: DEPOSIT_ADDR,
    l1TxHash: L1_TX_HASH,
    l1ChainId: L1_CHAIN_ID.SEPOLIA,
    amount: "12.5",
    tokenSymbol: "USDC",
    walletAddress: WALLET_ADDR,
    phase: "done",
    startTime: 1_700_000_000_000,
    ...overrides,
  }
}

async function newStore(): Promise<DepositStorage> {
  resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
  const adapter = new InMemoryStorageAdapter()
  const store = DepositStorage.get(adapter)
  await store.load()
  return store
}

describe("DepositStorage import surface", () => {
  beforeEach(() => {
    resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
  })

  describe("insertIfAbsent", () => {
    it("inserts into an empty store and reports it inserted", async () => {
      const store = await newStore()

      const inserted = await store.insertIfAbsent(makeRecord())

      expect(inserted).toBe(true)
      const record = store.get(DEPOSIT_ADDR)
      expect(record).not.toBeNull()
      expect(record?.phase).toBe("done")
      expect(record?.amount).toBe("12.5")
    })

    it("does not overwrite an existing record's fields (skip-if-present)", async () => {
      const store = await newStore()
      await store.insertIfAbsent(makeRecord({ amount: "12.5", phase: "done" }))

      // Same key, different field values — must be skipped, not merged.
      const inserted = await store.insertIfAbsent(
        makeRecord({ amount: "999.9", tokenSymbol: "XXX", phase: "failed" }),
      )

      expect(inserted).toBe(false)
      const record = store.get(DEPOSIT_ADDR)
      expect(record?.amount).toBe("12.5")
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

    it("keys by the lowercased depositAddress when the caller passes mixed case", async () => {
      const store = await newStore()
      const mixed = "0xABCDEF0123456789abcdef0123456789ABCDEF01" as Address

      const first = await store.insertIfAbsent(makeRecord({ depositAddress: mixed }))
      // Lowercased variant collides with the same key — skipped.
      const second = await store.insertIfAbsent(
        makeRecord({ depositAddress: mixed.toLowerCase() as Address, amount: "999.9" }),
      )

      expect(first).toBe(true)
      expect(second).toBe(false)
      expect(store.get(mixed)?.amount).toBe("12.5")
    })
  })

  describe("listTerminal", () => {
    it("returns only terminal-phase records", async () => {
      const store = await newStore()
      await store.insertIfAbsent(makeRecord({ depositAddress: DEPOSIT_ADDR, phase: "done" }))
      await store.insertIfAbsent(makeRecord({ depositAddress: OTHER_ADDR, phase: "detecting" }))

      const terminal = store.listTerminal()

      expect(terminal).toHaveLength(1)
      expect(terminal[0]?.depositAddress).toBe(DEPOSIT_ADDR)
      expect(terminal[0]?.phase).toBe("done")
    })

    it("includes done, failed, and expired records", async () => {
      const store = await newStore()
      await store.insertIfAbsent(
        makeRecord({ depositAddress: "0x3333333333333333333333333333333333333333" as Address, phase: "done" }),
      )
      await store.insertIfAbsent(
        makeRecord({ depositAddress: "0x4444444444444444444444444444444444444444" as Address, phase: "failed" }),
      )
      await store.insertIfAbsent(
        makeRecord({ depositAddress: "0x5555555555555555555555555555555555555555" as Address, phase: "expired" }),
      )

      expect(store.listTerminal().map((r) => r.phase).sort()).toEqual(["done", "expired", "failed"])
    })

    it("excludes in-flight phases such as detecting", async () => {
      const store = await newStore()
      await store.insertIfAbsent(makeRecord({ depositAddress: DEPOSIT_ADDR, phase: "detecting" }))
      await store.insertIfAbsent(makeRecord({ depositAddress: OTHER_ADDR, phase: "sweeping" }))

      expect(store.listTerminal()).toEqual([])
    })
  })
})
