/**
 * Verified-transfer → request-row reconciliation: a pending outgoing request
 * carrying an unverified fulfilment claim flips to `fulfilled` only when the
 * verified incoming transfer with that hash lands and satisfies the request.
 */
import { describe, expect, it } from "vitest"

import type { IStorageAdapter } from "../../src/core/storages/adapter"
import { RequestStorage, type PaymentRequest } from "../../src/core/storages/RequestStorage"
import type { TokenTransaction } from "../../src/types/transactions"
import { reconcileRequestFulfillments } from "../../src/xmtp/requestFulfillmentReconciler"

function memoryAdapter(): IStorageAdapter {
  const map = new Map<string, string>()
  return {
    getItem: async (k) => map.get(k) ?? null,
    setItem: async (k, v) => void map.set(k, v),
    removeItem: async (k) => void map.delete(k),
    clear: async () => map.clear(),
  }
}

const TOKEN = "0x" + "aa".repeat(32)
const TX = "0x" + "ab".repeat(32)

function pendingRow(overrides: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    id: "req-1",
    contactTag: "alice",
    amount: 1,
    asset: "BOLD",
    direction: "outgoing",
    status: "pending",
    createdAt: 0,
    kind: "contact",
    amountAtomic: "1000000",
    tokenDecimals: 6,
    tokenAddress: TOKEN,
    fulfillmentTxHash: TX,
    ...overrides,
  }
}

function verifiedTx(overrides: Partial<TokenTransaction["token"]> = {}): TokenTransaction {
  return {
    action: "receive",
    status: "success",
    timestamp: 0,
    txHash: TX,
    token: {
      address: TOKEN,
      name: "BOLD",
      symbol: "BOLD",
      decimals: 6,
      logo: "",
      amount: 1,
      price: 1,
      ...overrides,
    },
  }
}

describe("reconcileRequestFulfillments", () => {
  it("flips a pending row whose claimed hash matches the verified transfer", async () => {
    const store = new RequestStorage(memoryAdapter())
    await store.add(pendingRow())
    await reconcileRequestFulfillments(store, verifiedTx())
    const row = await store.findById("req-1")
    expect(row?.status).toBe("fulfilled")
    expect(row?.fulfillmentTxHash).toBe(TX)
  })

  it("leaves the row pending when the transfer amount is short", async () => {
    const store = new RequestStorage(memoryAdapter())
    await store.add(pendingRow())
    await reconcileRequestFulfillments(store, verifiedTx({ amount: 0.5 }))
    expect((await store.findById("req-1"))?.status).toBe("pending")
  })

  it("leaves the row pending on token mismatch", async () => {
    const store = new RequestStorage(memoryAdapter())
    await store.add(pendingRow())
    await reconcileRequestFulfillments(store, verifiedTx({ address: "0x" + "bb".repeat(32) }))
    expect((await store.findById("req-1"))?.status).toBe("pending")
  })

  it("ignores rows without a claim, incoming rows, and unrelated hashes", async () => {
    const store = new RequestStorage(memoryAdapter())
    await store.add(pendingRow({ id: "no-claim", fulfillmentTxHash: undefined }))
    await store.add(pendingRow({ id: "incoming", direction: "incoming" }))
    await store.add(pendingRow({ id: "other-hash", fulfillmentTxHash: "0x" + "cd".repeat(32) }))
    await reconcileRequestFulfillments(store, verifiedTx())
    for (const id of ["no-claim", "incoming", "other-hash"]) {
      expect((await store.findById(id))?.status).toBe("pending")
    }
  })

  it("matches the claimed hash case-insensitively", async () => {
    const store = new RequestStorage(memoryAdapter())
    await store.add(pendingRow({ fulfillmentTxHash: TX.toUpperCase().replace("0X", "0x") }))
    await reconcileRequestFulfillments(store, verifiedTx())
    expect((await store.findById("req-1"))?.status).toBe("fulfilled")
  })
})

describe("RequestStorage.recordFulfillmentClaim", () => {
  it("records a claim on a pending row without changing status", async () => {
    const store = new RequestStorage(memoryAdapter())
    await store.add(pendingRow({ fulfillmentTxHash: undefined }))
    await store.recordFulfillmentClaim("req-1", TX)
    const row = await store.findById("req-1")
    expect(row?.status).toBe("pending")
    expect(row?.fulfillmentTxHash).toBe(TX)
  })

  it("does not touch non-pending rows", async () => {
    const store = new RequestStorage(memoryAdapter())
    await store.add(pendingRow({ status: "declined", fulfillmentTxHash: undefined }))
    await store.recordFulfillmentClaim("req-1", TX)
    expect((await store.findById("req-1"))?.fulfillmentTxHash).toBeUndefined()
  })
})
