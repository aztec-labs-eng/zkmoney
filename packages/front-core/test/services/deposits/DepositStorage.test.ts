import { beforeEach, describe, expect, it } from "vitest"
import type { Address, Hash } from "viem"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import {
  DepositStorage,
  type DepositPhase,
  type DepositRecord,
} from "../../../src/core/services/deposits/DepositStorage"

const DEPOSIT_ADDR = "0xabcdef0123456789abcdef0123456789abcdef01" as Address
const L1_TX_HASH = ("0x" + "ab".repeat(32)) as Hash
const WALLET_ADDR = "0x1111111111111111111111111111111111111111"

function makeFallback(): Omit<DepositRecord, "depositAddress" | "phase"> {
  return {
    l1TxHash: L1_TX_HASH,
    l1ChainId: L1_CHAIN_ID.SEPOLIA,
    amount: "12.5",
    tokenSymbol: "USDC",
    walletAddress: WALLET_ADDR,
    startTime: 1_700_000_000_000,
  }
}

async function newStore(): Promise<DepositStorage> {
  resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
  const adapter = new InMemoryStorageAdapter()
  const store = DepositStorage.get(adapter)
  await store.load()
  return store
}

describe("DepositStorage", () => {
  beforeEach(() => {
    resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
  })

  describe("upsert", () => {
    it("throws when no record exists and no fallback is supplied", async () => {
      const store = await newStore()

      await expect(store.upsert(DEPOSIT_ADDR, { phase: "l1_pending" })).rejects.toThrow(
        /no existing record .* and no fallback/,
      )
    })

    it("merges patch over fallback and inserts when no record exists and fallback is supplied", async () => {
      const store = await newStore()
      const fallback = makeFallback()

      await store.upsert(DEPOSIT_ADDR, { phase: "l1_pending" }, fallback)

      const record = store.get(DEPOSIT_ADDR)
      expect(record).not.toBeNull()
      expect(record?.phase).toBe("l1_pending")
      expect(record?.amount).toBe("12.5")
      expect(record?.tokenSymbol).toBe("USDC")
    })

    it("shallow-merges patch onto an existing record and ignores the fallback", async () => {
      const store = await newStore()
      await store.upsert(DEPOSIT_ADDR, { phase: "l1_pending" }, makeFallback())

      // Supply a fallback that WOULD overwrite if used — proves it's ignored.
      const differentFallback = {
        ...makeFallback(),
        amount: "999.9",
        tokenSymbol: "XXX",
      }

      await store.upsert(DEPOSIT_ADDR, { phase: "claiming", jobId: "j-1" }, differentFallback)

      const record = store.get(DEPOSIT_ADDR)
      expect(record?.phase).toBe("claiming")
      expect(record?.jobId).toBe("j-1")
      expect(record?.amount).toBe("12.5") // from first upsert, NOT differentFallback
      expect(record?.tokenSymbol).toBe("USDC")
    })

    it("keys by the lowercased depositAddress when the caller passes mixed case", async () => {
      const store = await newStore()
      const mixed = "0xABCDEF0123456789abcdef0123456789ABCDEF01" as Address

      await store.upsert(mixed, { phase: "l1_pending" }, makeFallback())

      // Retrievable by any case.
      expect(store.get(mixed)).not.toBeNull()
      expect(store.get(mixed.toLowerCase() as Address)).not.toBeNull()
      expect(store.get(mixed.toUpperCase() as Address)).not.toBeNull()
    })
  })

  describe("terminal phase endTime stamping", () => {
    const terminalPhases: DepositPhase[] = ["done", "failed", "expired"]

    it.each(terminalPhases)(
      "stamps endTime when transitioning into terminal phase %s with no existing endTime",
      async (phase) => {
        const store = await newStore()
        const before = Date.now()

        await store.upsert(DEPOSIT_ADDR, { phase }, makeFallback())

        const record = store.get(DEPOSIT_ADDR)
        expect(record?.phase).toBe(phase)
        expect(record?.endTime).toBeGreaterThanOrEqual(before)
      },
    )

    it("preserves an existing endTime when transitioning into the same terminal phase (idempotence)", async () => {
      const store = await newStore()
      await store.upsert(DEPOSIT_ADDR, { phase: "done", endTime: 42 }, makeFallback())

      await store.upsert(DEPOSIT_ADDR, { phase: "done", claimTxHash: "0xabc" })

      expect(store.get(DEPOSIT_ADDR)?.endTime).toBe(42)
    })

    it("leaves endTime unset when the phase is non-terminal", async () => {
      const store = await newStore()
      await store.upsert(DEPOSIT_ADDR, { phase: "l1_pending" }, makeFallback())

      expect(store.get(DEPOSIT_ADDR)?.endTime).toBeUndefined()
    })
  })

  describe("delegation smoke", () => {
    it("remove deletes an existing record", async () => {
      const store = await newStore()
      await store.upsert(DEPOSIT_ADDR, { phase: "l1_pending" }, makeFallback())

      await store.remove(DEPOSIT_ADDR)

      expect(store.get(DEPOSIT_ADDR)).toBeNull()
    })

    it("clearAll empties the store", async () => {
      const store = await newStore()
      const other = "0x2222222222222222222222222222222222222222" as Address
      await store.upsert(DEPOSIT_ADDR, { phase: "l1_pending" }, makeFallback())
      await store.upsert(other, { phase: "detecting" }, makeFallback())

      await store.clearAll()

      expect(store.list()).toEqual([])
    })
  })
})
