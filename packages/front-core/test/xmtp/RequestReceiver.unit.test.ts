import { describe, it, expect } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import { createRequests } from "../../src/engine/messaging/requests"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { memoryStore } from "../../src/engine/store/store"
import { RequestReceiver, fulfillmentSatisfiesRequest } from "../../src/xmtp/RequestReceiver"
import type { TokenTransaction } from "../../src/types/transactions"
import type {
  IncomingRequestInput,
  RequestSenderPolicy,
  RequestStoreWrites,
  RequestTagBindingResolver,
  StoredRequestView,
} from "../../src/xmtp/requestReceiverTypes"
import { storeWrites } from "./requestStoreWrites"

class FakeStore implements RequestStoreWrites {
  added: IncomingRequestInput[] = []
  declined: string[] = []
  claimed: string[] = []
  shown: string[] = []
  insertResult = true
  overBudget = false
  applyResult = true
  throwOnAdd = false
  rows: Record<string, StoredRequestView> = {}

  async findById(requestId: string): Promise<StoredRequestView | null> {
    return this.rows[requestId] ?? null
  }

  async addIncomingRequest(
    input: IncomingRequestInput,
  ): Promise<{ inserted: boolean; overBudget?: true }> {
    if (this.throwOnAdd) throw new Error("storage down")
    this.added.push(input)
    if (this.overBudget) return { inserted: false, overBudget: true }
    return { inserted: this.insertResult }
  }

  async decline(requestId: string): Promise<{ applied: boolean }> {
    this.declined.push(requestId)
    return { applied: this.applyResult }
  }

  cancelled: string[] = []

  async cancel(requestId: string): Promise<{ applied: boolean }> {
    this.cancelled.push(requestId)
    return { applied: this.applyResult }
  }

  reminded: [string, string, number][] = []

  async remind(requestId: string, requesterTag: string, at: number): Promise<{ applied: boolean }> {
    this.reminded.push([requestId, requesterTag, at])
    return { applied: this.applyResult }
  }

  async claimPaidAnotherWay(requestId: string): Promise<{ applied: boolean }> {
    this.claimed.push(requestId)
    return { applied: this.applyResult }
  }

  async setDepositAddress(requestId: string): Promise<{ applied: boolean }> {
    this.shown.push(requestId)
    return { applied: this.applyResult }
  }
}

const TOKEN = "0x" + "aa".repeat(32)
const TX = "0x" + "ab".repeat(32)

function receiveTx(overrides: Partial<TokenTransaction["token"]> = {}): TokenTransaction {
  return {
    action: "receive",
    status: "success",
    timestamp: 0,
    txHash: TX,
    token: {
      address: TOKEN,
      name: "DAI",
      symbol: "DAI",
      decimals: 6,
      logo: "",
      amount: 1,
      price: 1,
      ...overrides,
    },
  }
}

const requestContent: AztecPaymentRequestContent = {
  kind: "request",
  requestId: "req-1",
  requesterTag: "alice",
  amountAtomic: "1000000",
  token: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
  tokenSymbol: "DAI",
  decimals: 6,
  networkId: "aztec-sandbox",
}

describe("RequestReceiver", () => {
  it("inserts an incoming request and reports accepted", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({ content: requestContent })
    expect(result).toEqual({ status: "accepted", kind: "request" })
    expect(store.added[0].requesterTag).toBe("alice")
    expect(store.added[0].tokenAddress).toBe(requestContent.token)
  })

  it("reports duplicate when the request already exists", async () => {
    const store = new FakeStore()
    store.insertResult = false
    const result = await new RequestReceiver(store).process({ content: requestContent })
    expect(result).toEqual({ status: "duplicate" })
  })

  it("passes a request sent again to the store as a reminder, at its send time", async () => {
    const store = new FakeStore()
    store.insertResult = false
    const receiver = new RequestReceiver(store)
    expect(await receiver.process({ content: requestContent, sentAt: 50 })).toEqual({
      status: "duplicate",
    })
    await receiver.process({ content: requestContent })
    expect(store.reminded).toEqual([["req-1", "alice", 50]])
  })

  it("records no reminder for a request it inserts", async () => {
    const store = new FakeStore()
    await new RequestReceiver(store).process({ content: requestContent, sentAt: 50 })
    expect(store.reminded).toEqual([])
  })

  it("ignores a request the store's budgets are too full to keep", async () => {
    const store = new FakeStore()
    store.overBudget = true
    const result = await new RequestReceiver(store).process({ content: requestContent })
    expect(result).toEqual({ status: "ignored", reason: "over-budget" })
  })

  it.each([" Alice ", "@alice.zk.money"])(
    "binds a request from %j to alice and saves it under her tag",
    async (claimed) => {
      const requests = createRequests({
        milestones: { reached: () => true },
        db: openDatabase(memoryBackend()),
        payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
      })
      await requests.ready
      const binding: RequestTagBindingResolver = {
        resolveXmtpBinding: async (tag) => (tag === "alice" ? "0xalice" : null),
      }
      const receiver = new RequestReceiver(storeWrites(requests), undefined, binding)
      const result = await receiver.process({
        content: { ...requestContent, requesterTag: claimed },
        senderXmtpAddresses: ["0xalice"],
      })

      expect(result).toEqual({ status: "accepted", kind: "request" })
      const [saved] = await requests.all()
      expect(saved.contactTag).toBe("alice")
    },
  )

  it("ignores a request whose requester tag is no tag, and saves nothing", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({
      content: { ...requestContent, requesterTag: "bob smith" },
    })
    expect(result).toEqual({ status: "ignored", reason: "invalid-requester-tag" })
    expect(store.added).toHaveLength(0)
  })

  it("applies a declined signal", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({
      content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
    })
    expect(result).toEqual({ status: "accepted", kind: "request-declined" })
    expect(store.declined).toHaveLength(1)
  })

  it("applies a requester's cancel, and ignores one with no request to close", async () => {
    const store = new FakeStore()
    const cancel = {
      content: { kind: "request-cancelled", requestId: "req-1", networkId: "aztec-sandbox" },
    } as const
    expect(await new RequestReceiver(store).process(cancel)).toEqual({
      status: "accepted",
      kind: "request-cancelled",
    })
    expect(store.cancelled).toEqual(["req-1"])
    store.applyResult = false
    expect(await new RequestReceiver(store).process(cancel)).toEqual({
      status: "ignored",
      reason: "no-matching-request",
    })
  })

  it("defers on a store-write throw", async () => {
    const store = new FakeStore()
    store.throwOnAdd = true
    const result = await new RequestReceiver(store).process({ content: requestContent })
    expect(result).toEqual({ status: "deferred", reason: "store-write-failure" })
  })

  describe("sender binding check", () => {
    const noopLogger = { warn: () => undefined }

    function bindingOf(map: Record<string, string | null>): RequestTagBindingResolver {
      return { resolveXmtpBinding: async (tag) => map[tag] ?? null }
    }

    it("skips a request whose claimed requesterTag is not bound to the DM peer", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xmallory"],
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a request whose tag has no published binding", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({}))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xmallory"],
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a request when the DM peer is unresolvable", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({ content: requestContent, senderXmtpAddresses: [] })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("accepts a request whose binding matches the peer, case-insensitively", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xAlice" }))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xALICE"],
      })
      expect(result).toEqual({ status: "accepted", kind: "request" })
      expect(store.added).toHaveLength(1)
    })

    it("defers on a binding-resolver transport failure, never accepts", async () => {
      const store = new FakeStore()
      const binding: RequestTagBindingResolver = {
        resolveXmtpBinding: async () => {
          throw new Error("registry gateway down")
        },
      }
      const receiver = new RequestReceiver(store, noopLogger, binding)
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xalice"],
      })
      expect(result).toEqual({ status: "deferred", reason: "binding-resolver-unavailable" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a declined flip from a peer not bound to the row's contactTag", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
        senderXmtpAddresses: ["0xmallory"],
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.declined).toHaveLength(0)
    })

    it("skips a cancel from a peer not bound to the requester's tag", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "incoming" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const cancel = (peer: string) =>
        receiver.process({
          content: { kind: "request-cancelled", requestId: "req-1", networkId: "aztec-sandbox" },
          senderXmtpAddresses: [peer],
        })
      expect(await cancel("0xmallory")).toEqual({
        status: "ignored",
        reason: "sender-binding-mismatch",
      })
      expect(store.cancelled).toEqual([])
      expect(await cancel("0xalice")).toEqual({ status: "accepted", kind: "request-cancelled" })
      expect(store.cancelled).toEqual(["req-1"])
    })

    it("takes a split payer's claim and shown address from any sender: no tag binds them", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({}))
      const common = { requestId: "req-1", networkId: "aztec-sandbox" }
      const claim = await receiver.process({
        content: { kind: "request-paid-another-way", ...common, method: 2 },
        senderXmtpAddresses: ["0xthrowaway"],
      })
      const shown = await receiver.process({
        content: {
          kind: "request-deposit-address",
          ...common,
          sipaAddress: "0x" + "ab".repeat(20),
        },
        senderXmtpAddresses: ["0xthrowaway"],
      })
      expect([claim.status, shown.status]).toEqual(["accepted", "accepted"])
      store.applyResult = false
      const again = await receiver.process({
        content: { kind: "request-paid-another-way", ...common, method: 2 },
      })
      expect(again).toEqual({ status: "ignored", reason: "no-matching-request" })
    })

    it("ignores a flip with no matching row without resolving the binding", async () => {
      const store = new FakeStore()
      let resolved = 0
      const binding: RequestTagBindingResolver = {
        resolveXmtpBinding: async () => {
          resolved += 1
          return "0xalice"
        },
      }
      const receiver = new RequestReceiver(store, noopLogger, binding)
      const result = await receiver.process({
        content: { kind: "request-declined", requestId: "unknown", networkId: "aztec-sandbox" },
        senderXmtpAddresses: ["0xalice"],
      })
      expect(result).toEqual({ status: "ignored", reason: "no-matching-request" })
      expect(resolved).toBe(0)
      expect(store.declined).toHaveLength(0)
    })
  })

  describe("sender policy", () => {
    const policyOf = (admitted: string[]): RequestSenderPolicy => ({
      admitsRequester: async (tag) => admitted.includes(tag),
    })

    it("skips a refused requester before the binding is resolved", async () => {
      const store = new FakeStore()
      let resolved = 0
      const binding: RequestTagBindingResolver = {
        resolveXmtpBinding: async () => {
          resolved += 1
          return "0xalice"
        },
      }
      const receiver = new RequestReceiver(store, undefined, binding, policyOf([]))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xalice"],
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-not-admitted" })
      expect(resolved).toBe(0)
      expect(store.added).toHaveLength(0)
    })

    it("stores an admitted requester", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, undefined, undefined, policyOf(["alice"]))
      const result = await receiver.process({ content: requestContent })
      expect(result).toEqual({ status: "accepted", kind: "request" })
      expect(store.added).toHaveLength(1)
    })

    it("admits when the policy throws, so a broken contact read never holds the inbox", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, undefined, undefined, {
        admitsRequester: async () => {
          throw new Error("contacts unreadable")
        },
      })
      const result = await receiver.process({ content: requestContent })
      expect(result).toEqual({ status: "accepted", kind: "request" })
      expect(store.added).toHaveLength(1)
    })

    it("does not gate a declined signal", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, undefined, undefined, policyOf([]))
      const result = await receiver.process({
        content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
      })
      expect(result).toEqual({ status: "accepted", kind: "request-declined" })
    })
  })

  describe("fulfillmentSatisfiesRequest", () => {
    const tx = receiveTx()

    it("matches token addresses, skipping the check when the row has none", () => {
      expect(fulfillmentSatisfiesRequest({ amountAtomic: "1000000", tokenDecimals: 6 }, tx)).toBe(
        true,
      )
      expect(
        fulfillmentSatisfiesRequest(
          { amountAtomic: "1000000", tokenDecimals: 6, tokenAddress: "0x" + "11".repeat(32) },
          tx,
        ),
      ).toBe(false)
    })

    it('treats amountAtomic "0" as any-amount', () => {
      expect(fulfillmentSatisfiesRequest({ amountAtomic: "0", tokenDecimals: 6 }, tx)).toBe(true)
    })

    it("falls back to the display amount when atomic fields are absent", () => {
      expect(fulfillmentSatisfiesRequest({ amount: 2 }, tx)).toBe(false)
      expect(fulfillmentSatisfiesRequest({ amount: 1 }, tx)).toBe(true)
    })

    it("tolerates float drift just below the exact-amount boundary", () => {
      expect(
        fulfillmentSatisfiesRequest(
          { amountAtomic: "1000000", tokenDecimals: 6, tokenAddress: TOKEN },
          receiveTx({ amount: 0.9999999999999999 }),
        ),
      ).toBe(true)
    })

    it("compares raw base units when both sides carry them — an inflated display cannot mask dust", () => {
      // A payer asserting decimals:0 makes 1 base unit display as 1.0 whole token.
      const dust: TokenTransaction = { ...receiveTx({ amount: 1, decimals: 0 }), amountAtomic: "1" }
      expect(fulfillmentSatisfiesRequest({ amountAtomic: "1000000", tokenDecimals: 6 }, dust)).toBe(
        false,
      )
      const exact: TokenTransaction = { ...receiveTx(), amountAtomic: "1000000" }
      expect(
        fulfillmentSatisfiesRequest({ amountAtomic: "1000000", tokenDecimals: 6 }, exact),
      ).toBe(true)
    })
  })
})
