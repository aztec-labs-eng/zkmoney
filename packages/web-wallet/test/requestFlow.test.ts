import { describe, expect, it, vi } from "vitest"
import { RequestStorage, type IStorageAdapter, type PaymentRequest } from "@obsidion/front-core"
import {
  announceOutgoingRequest,
  declineIncomingRequest,
  fulfillLinkRequest,
  fulfillRequest,
  newOutgoingRequest,
} from "../src/features/contacts/requestFlow"

function memStorage(): IStorageAdapter {
  const m = new Map<string, string>()
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => {
      m.set(k, v)
    },
    removeItem: async (k) => {
      m.delete(k)
    },
    clear: async () => {
      m.clear()
    },
  }
}

const TOKEN = { address: "0x" + "1".repeat(64), symbol: "BOLD", decimals: 9 }

function incomingRow(overrides: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    id: "req-1",
    contactTag: "alice",
    amount: 25,
    asset: "BOLD",
    direction: "incoming",
    status: "pending",
    createdAt: Date.now(),
    kind: "contact",
    networkId: "testnet",
    ...overrides,
  }
}

describe("newOutgoingRequest", () => {
  it("mints a pending outgoing contact row with exact base units", () => {
    const row = newOutgoingRequest("alice", "25.50", 9)
    expect(row).not.toBeNull()
    expect(row).toMatchObject({
      contactTag: "alice",
      amount: 25.5,
      asset: "BOLD",
      direction: "outgoing",
      status: "pending",
      kind: "contact",
      amountAtomic: "25500000000",
      tokenDecimals: 9,
    })
    expect(row!.id).toMatch(/^req-/)
  })

  it("rejects non-positive and unparseable amounts", () => {
    expect(newOutgoingRequest("alice", "0", 9)).toBeNull()
    expect(newOutgoingRequest("alice", "-3", 9)).toBeNull()
    expect(newOutgoingRequest("alice", "nope", 9)).toBeNull()
    expect(newOutgoingRequest("alice", "", 9)).toBeNull()
  })

  it("keeps exact base units for tiny amounts that stringify to scientific notation", () => {
    const row = newOutgoingRequest("alice", "0.0000001", 18)
    expect(row).not.toBeNull()
    expect(row!.amountAtomic).toBe("100000000000")
  })
})

describe("announceOutgoingRequest", () => {
  const row = { ...incomingRow(), direction: "outgoing" as const, amountAtomic: "25000000000" }

  it("announces over XMTP with the resolved address and requester identity", async () => {
    const announce = vi.fn().mockResolvedValue({ status: "sent", messageId: "m1" })
    await announceOutgoingRequest(row, {
      broadcaster: { announce },
      resolveXmtpAddress: async () => "0xabc",
      requesterTag: "bob",
      networkId: "testnet",
      token: TOKEN,
    })
    expect(announce).toHaveBeenCalledWith({
      recipientXmtpAddress: "0xabc",
      requestId: row.id,
      requesterTag: "bob",
      amountAtomic: "25000000000",
      token: TOKEN,
      networkId: "testnet",
      note: undefined,
      expiresAt: undefined,
    })
  })

  it("skips silently when the contact has no XMTP binding", async () => {
    const announce = vi.fn()
    await announceOutgoingRequest(row, {
      broadcaster: { announce },
      resolveXmtpAddress: async () => null,
      requesterTag: "bob",
      networkId: "testnet",
      token: TOKEN,
    })
    expect(announce).not.toHaveBeenCalled()
  })

  it("never throws — a resolve failure is swallowed (the local row is authoritative)", async () => {
    await expect(
      announceOutgoingRequest(row, {
        broadcaster: { announce: vi.fn() },
        resolveXmtpAddress: async () => {
          throw new Error("registry down")
        },
        requesterTag: "bob",
        networkId: "testnet",
        token: TOKEN,
      }),
    ).resolves.toBeUndefined()
  })
})

describe("declineIncomingRequest", () => {
  it("flips a pending incoming row to declined and signals the requester", async () => {
    const store = new RequestStorage(memStorage())
    await store.add(incomingRow())
    const signalDeclined = vi.fn().mockResolvedValue({ status: "sent", messageId: "m1" })
    const applied = await declineIncomingRequest("req-1", {
      store,
      broadcaster: { signalDeclined },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "fallback-net",
    })
    expect(applied).toBe(true)
    expect((await store.findById("req-1"))!.status).toBe("declined")
    expect(signalDeclined).toHaveBeenCalledWith({
      recipientXmtpAddress: "0xabc",
      requestId: "req-1",
      networkId: "testnet",
    })
  })

  it("never regresses a fulfilled row (monotonic guard) and sends no signal", async () => {
    const store = new RequestStorage(memStorage())
    await store.add(incomingRow({ status: "fulfilled", fulfillmentTxHash: "0xdead" }))
    const signalDeclined = vi.fn()
    const applied = await declineIncomingRequest("req-1", {
      store,
      broadcaster: { signalDeclined },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    expect(applied).toBe(false)
    expect((await store.findById("req-1"))!.status).toBe("fulfilled")
    expect(signalDeclined).not.toHaveBeenCalled()
  })

  it("re-declining an already-declined row is a no-op", async () => {
    const store = new RequestStorage(memStorage())
    await store.add(incomingRow({ status: "declined" }))
    const signalDeclined = vi.fn()
    const applied = await declineIncomingRequest("req-1", {
      store,
      broadcaster: { signalDeclined },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    expect(applied).toBe(false)
    expect(signalDeclined).not.toHaveBeenCalled()
  })

  it("still declines locally when the XMTP sender is absent or the signal fails", async () => {
    const store = new RequestStorage(memStorage())
    await store.add(incomingRow())
    const applied = await declineIncomingRequest("req-1", {
      store,
      broadcaster: null,
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    expect(applied).toBe(true)
    expect((await store.findById("req-1"))!.status).toBe("declined")
  })
})

describe("fulfillRequest", () => {
  const TX = "0x" + "ab".repeat(32)

  it("flips a pending row to fulfilled with the tx hash and signals the requester", async () => {
    const store = new RequestStorage(memStorage())
    await store.add(incomingRow())
    const signalFulfilled = vi.fn().mockResolvedValue({ status: "sent", messageId: "m1" })
    const applied = await fulfillRequest("req-1", TX, {
      store,
      broadcaster: { signalFulfilled },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "fallback-net",
    })
    expect(applied).toBe(true)
    const row = (await store.findById("req-1"))!
    expect(row.status).toBe("fulfilled")
    expect(row.fulfillmentTxHash).toBe(TX)
    expect(signalFulfilled).toHaveBeenCalledWith({
      recipientXmtpAddress: "0xabc",
      requestId: "req-1",
      fulfillmentTxHash: TX,
      networkId: "testnet",
    })
  })

  it("fulfilled overrides a declined row — a real on-chain payment is authoritative", async () => {
    const store = new RequestStorage(memStorage())
    await store.add(incomingRow({ status: "declined" }))
    const signalFulfilled = vi.fn()
    const applied = await fulfillRequest("req-1", TX, {
      store,
      broadcaster: { signalFulfilled },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    expect(applied).toBe(true)
    expect((await store.findById("req-1"))!.status).toBe("fulfilled")
  })

  it("still fulfills locally when the XMTP sender is absent or the signal throws", async () => {
    const store = new RequestStorage(memStorage())
    await store.add(incomingRow())
    const applied = await fulfillRequest("req-1", TX, {
      store,
      broadcaster: null,
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    expect(applied).toBe(true)
    expect((await store.findById("req-1"))!.status).toBe("fulfilled")

    const store2 = new RequestStorage(memStorage())
    await store2.add(incomingRow())
    const applied2 = await fulfillRequest("req-1", TX, {
      store: store2,
      broadcaster: {
        signalFulfilled: vi.fn().mockRejectedValue(new Error("xmtp down")),
      },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    expect(applied2).toBe(true)
    expect((await store2.findById("req-1"))!.status).toBe("fulfilled")
  })
})

describe("fulfillLinkRequest", () => {
  const TX = "0x" + "ab".repeat(32)
  const ID = "0x" + "0a".repeat(32)

  it("signals the requester even with NO stored row (the payer never has one for a link)", async () => {
    const store = new RequestStorage(memStorage())
    const signalFulfilled = vi.fn().mockResolvedValue({ status: "sent", messageId: "m1" })
    await fulfillLinkRequest(ID, TX, "alice", {
      store,
      broadcaster: { signalFulfilled },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    expect(signalFulfilled).toHaveBeenCalledWith({
      recipientXmtpAddress: "0xabc",
      requestId: ID,
      fulfillmentTxHash: TX,
      networkId: "testnet",
    })
  })

  it("flips a local row too when one happens to exist", async () => {
    const store = new RequestStorage(memStorage())
    await store.add(incomingRow({ id: ID }))
    await fulfillLinkRequest(ID, TX, "alice", {
      store,
      broadcaster: null,
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    const row = (await store.findById(ID))!
    expect(row.status).toBe("fulfilled")
    expect(row.fulfillmentTxHash).toBe(TX)
  })

  it("is silent on a null broadcaster, a tag with no binding, and a throwing signal", async () => {
    const store = new RequestStorage(memStorage())
    await fulfillLinkRequest(ID, TX, "alice", {
      store,
      broadcaster: null,
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    const signalFulfilled = vi.fn()
    await fulfillLinkRequest(ID, TX, "alice", {
      store,
      broadcaster: { signalFulfilled },
      resolveXmtpAddress: async () => null,
      networkId: "testnet",
    })
    expect(signalFulfilled).not.toHaveBeenCalled()
    await fulfillLinkRequest(ID, TX, "alice", {
      store,
      broadcaster: { signalFulfilled: vi.fn().mockRejectedValue(new Error("xmtp down")) },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
  })
})
