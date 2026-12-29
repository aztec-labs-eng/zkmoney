import { describe, expect, it, vi } from "vitest"
import {
  createRequests,
  memoryBackend,
  openDatabase,
  memoryStore,
  type StoredRequest,
} from "@obsidion/front-core/headless"
import {
  announceOutgoingRequest,
  cancelOutgoingRequest,
  declineIncomingRequest,
  newOutgoingRequest,
} from "../../../src/flows/contacts/requestFlow"

const memRequests = () =>
  createRequests({
    milestones: { reached: () => true },
    db: openDatabase(memoryBackend()),
    payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
  })

const NOW = 1_800_000_000_000
const TOKEN = { address: "0x" + "1".repeat(64), symbol: "DAI", decimals: 9 }

function incomingRow(overrides: Partial<StoredRequest> = {}): StoredRequest {
  return {
    id: "req-1",
    contactTag: "alice",
    amountAtomic: "25000000000",
    tokenDecimals: 9,
    asset: "DAI",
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
    const row = newOutgoingRequest("alice", "25.50", 9, NOW)
    expect(row).not.toBeNull()
    expect(row).toMatchObject({
      contactTag: "alice",
      asset: "DAI",
      direction: "outgoing",
      status: "pending",
      createdAt: NOW,
      kind: "contact",
      amountAtomic: "25500000000",
      tokenDecimals: 9,
    })
    expect(row!.id).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("keeps a trimmed note and drops a blank one", () => {
    expect(newOutgoingRequest("alice", "1", 9, NOW, "  dinner ")!.note).toBe("dinner")
    expect(newOutgoingRequest("alice", "1", 9, NOW, "   ")!.note).toBeUndefined()
    expect(newOutgoingRequest("alice", "1", 9, NOW)!.note).toBeUndefined()
  })

  it("rejects non-positive and unparseable amounts", () => {
    expect(newOutgoingRequest("alice", "0", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "-3", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "nope", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "", 9, NOW)).toBeNull()
  })

  it("rejects what the amount field rejects: notation, spaces, sub-cents and unsafe numbers", () => {
    expect(newOutgoingRequest("alice", "1e3", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", " 1", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "1.111", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "9007199254740993", 9, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", ".5", 9, NOW)!.amountAtomic).toBe("500000000")
  })

  it("rejects sub-cent amounts and keeps exact base units for cents", () => {
    expect(newOutgoingRequest("alice", "0.0000001", 18, NOW)).toBeNull()
    expect(newOutgoingRequest("alice", "0.01", 18, NOW)!.amountAtomic).toBe("10000000000000000")
  })
})

describe("announceOutgoingRequest", () => {
  const row = { ...incomingRow(), direction: "outgoing" as const }

  it("announces over XMTP with the resolved address and requester identity", async () => {
    const announce = vi.fn().mockResolvedValue({ status: "sent", messageId: "m1" })
    const delivered = await announceOutgoingRequest(row, {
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
    expect(delivered).toBe(true)
  })

  it("reports a send the broadcaster did not make as not delivered", async () => {
    const announce = vi
      .fn()
      .mockResolvedValue({ status: "failed", failure: { code: "request.undelivered" } })
    const delivered = await announceOutgoingRequest(row, {
      broadcaster: { announce },
      resolveXmtpAddress: async () => "0xabc",
      requesterTag: "bob",
      networkId: "testnet",
      token: TOKEN,
    })
    expect(delivered).toBe(false)
  })

  it("skips silently when the contact has no XMTP binding", async () => {
    const announce = vi.fn()
    const delivered = await announceOutgoingRequest(row, {
      broadcaster: { announce },
      resolveXmtpAddress: async () => null,
      requesterTag: "bob",
      networkId: "testnet",
      token: TOKEN,
    })
    expect(announce).not.toHaveBeenCalled()
    expect(delivered).toBe(false)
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
    ).resolves.toBe(false)
  })
})

describe("declineIncomingRequest", () => {
  it("flips a pending incoming row to declined and signals the requester", async () => {
    const store = memRequests()
    await store.add(incomingRow())
    const signalDeclined = vi.fn().mockResolvedValue({ status: "sent", messageId: "m1" })
    const applied = await declineIncomingRequest("req-1", {
      store,
      broadcaster: { signalDeclined },
      resolveXmtpAddress: async () => "0xabc",
      networkId: "fallback-net",
    })
    expect(applied).toBe(true)
    expect((await store.get("req-1"))!.status).toBe("declined")
    expect(signalDeclined).toHaveBeenCalledWith({
      recipientXmtpAddress: "0xabc",
      requestId: "req-1",
      networkId: "testnet",
    })
  })

  it("re-declining an already-declined row is a no-op", async () => {
    const store = memRequests()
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
    const store = memRequests()
    await store.add(incomingRow())
    const applied = await declineIncomingRequest("req-1", {
      store,
      broadcaster: null,
      resolveXmtpAddress: async () => "0xabc",
      networkId: "testnet",
    })
    expect(applied).toBe(true)
    expect((await store.get("req-1"))!.status).toBe("declined")
  })
})
describe("cancelOutgoingRequest", () => {
  const deps = (store: ReturnType<typeof memRequests>, signalCancelled = vi.fn()) => ({
    store,
    broadcaster: { signalCancelled },
    resolveXmtpAddress: async () => "0xabc",
    networkId: "fallback-net",
    now: () => 0,
  })

  it("cancels a request sent to a contact and tells the payer", async () => {
    const store = memRequests()
    await store.add(incomingRow({ direction: "outgoing" }))
    const signalCancelled = vi.fn().mockResolvedValue({ status: "sent", messageId: "m1" })
    expect(await cancelOutgoingRequest("req-1", deps(store, signalCancelled))).toBe(true)
    expect((await store.get("req-1"))!.status).toBe("cancelled")
    expect(signalCancelled).toHaveBeenCalledWith({
      recipientXmtpAddress: "0xabc",
      requestId: "req-1",
      networkId: "testnet",
    })
  })

  it("tells nobody about a request link, or a request already closed", async () => {
    const store = memRequests()
    await store.add(incomingRow({ direction: "outgoing", kind: "link", contactTag: "" }))
    await store.add(incomingRow({ id: "req-2", direction: "outgoing", status: "declined" }))
    const signalCancelled = vi.fn()
    expect(await cancelOutgoingRequest("req-1", deps(store, signalCancelled))).toBe(true)
    expect(await cancelOutgoingRequest("req-2", deps(store, signalCancelled))).toBe(false)
    expect(signalCancelled).not.toHaveBeenCalled()
  })

  it("still cancels locally when the payer can't be told", async () => {
    const store = memRequests()
    await store.add(incomingRow({ direction: "outgoing" }))
    const signalCancelled = vi.fn().mockRejectedValue(new Error("offline"))
    expect(await cancelOutgoingRequest("req-1", deps(store, signalCancelled))).toBe(true)
    expect((await store.get("req-1"))!.status).toBe("cancelled")
  })
})
