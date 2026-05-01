import { beforeEach, describe, expect, it } from "vitest"
import type { Address, Hash } from "viem"
import { WithdrawalStore } from "../../../src/backend/bridge/WithdrawalStore"
import type { WithdrawalRecord } from "../../../src/backend/bridge/types"
import { InMemoryStorage } from "../../helpers/InMemoryStorage"

const STORAGE_KEY = "@obsidion/withdrawals/records"
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const L2_TX_MIXED = ("0xAAbbCCdd" + "11".repeat(28)) as Hash
const L2_TX = L2_TX_MIXED.toLowerCase() as Hash

function resetWithdrawalStore(): void {
  ;(WithdrawalStore as unknown as { instance: WithdrawalStore | null }).instance = null
}

function withdrawal(overrides: Partial<WithdrawalRecord> = {}): WithdrawalRecord {
  return {
    localId: "local-1",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1.0",
    tokenSymbol: "USDC",
    phase: "submitting",
    startTime: 1_700_000_000_000,
    ...overrides,
  } as WithdrawalRecord
}

async function freshStore(storage = new InMemoryStorage()): Promise<{
  storage: InMemoryStorage
  store: WithdrawalStore
}> {
  resetWithdrawalStore()
  const store = WithdrawalStore.get(storage)
  await store.load()
  return { storage, store }
}

describe("WithdrawalStore stable localId keying", () => {
  beforeEach(() => {
    resetWithdrawalStore()
  })

  it("creates withdrawals under localId and marks mined without changing identity", async () => {
    const { storage, store } = await freshStore()

    await store.create(withdrawal())
    await store.markMined("local-1", L2_TX_MIXED, 100, "1000000")

    const persisted = JSON.parse(storage.raw(STORAGE_KEY) ?? "{}") as Record<
      string,
      WithdrawalRecord
    >
    expect(Object.keys(persisted)).toEqual(["local-1"])
    expect(store.get("local-1")).toMatchObject({
      localId: "local-1",
      l2TxHash: L2_TX_MIXED,
      phase: "l2_mined",
      blockNumber: 100,
      rawAmount: "1000000",
    })
  })

  it("resolves and patches mined withdrawals by l2TxHash while persisting under localId", async () => {
    const { storage, store } = await freshStore()

    await store.create(withdrawal())
    await store.markMined("local-1", L2_TX_MIXED, 100, "1000000")

    expect(store.getByL2TxHash(L2_TX)).toBe(store.get("local-1"))
    expect(store.get(L2_TX_MIXED.toUpperCase())).toBe(store.get("local-1"))

    await store.patch(L2_TX, { phase: "awaiting_proven", jobId: "job-1" })

    const persisted = JSON.parse(storage.raw(STORAGE_KEY) ?? "{}") as Record<
      string,
      WithdrawalRecord
    >
    expect(Object.keys(persisted)).toEqual(["local-1"])
    expect(persisted["local-1"]).toMatchObject({
      phase: "awaiting_proven",
      jobId: "job-1",
      l2TxHash: L2_TX_MIXED,
    })
  })

  it("normalizes legacy l2TxHash-keyed storage back under localId on load", async () => {
    const storage = new InMemoryStorage()
    await storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        [L2_TX]: withdrawal({
          localId: "legacy-local",
          l2TxHash: L2_TX,
          phase: "awaiting_proven",
          jobId: "job-legacy",
        }),
      }),
    )

    const { store } = await freshStore(storage)

    expect(store.get("legacy-local")).toMatchObject({
      localId: "legacy-local",
      l2TxHash: L2_TX,
      jobId: "job-legacy",
    })
    expect(store.getByL2TxHash(L2_TX)).toBe(store.get("legacy-local"))
    const persisted = JSON.parse(storage.raw(STORAGE_KEY) ?? "{}") as Record<
      string,
      WithdrawalRecord
    >
    expect(Object.keys(persisted)).toEqual(["legacy-local"])
  })

  it("merges duplicate legacy entries for the same localId, keeping later progress", async () => {
    const storage = new InMemoryStorage()
    await storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        "dupe-local": withdrawal({
          localId: "dupe-local",
          phase: "l2_mined",
          l2TxHash: L2_TX,
          blockNumber: 100,
        }),
        [L2_TX]: withdrawal({
          localId: "dupe-local",
          phase: "finalizing_l1",
          l2TxHash: L2_TX,
          blockNumber: 100,
          rawAmount: "1000000",
          jobId: "job-newer",
        }),
      }),
    )

    const { store } = await freshStore(storage)

    expect(store.list()).toHaveLength(1)
    expect(store.get("dupe-local")).toMatchObject({
      phase: "finalizing_l1",
      l2TxHash: L2_TX,
      rawAmount: "1000000",
      jobId: "job-newer",
    })
  })
})
