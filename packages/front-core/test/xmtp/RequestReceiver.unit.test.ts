import { describe, it, expect } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import { RequestReceiver, fulfillmentSatisfiesRequest } from "../../src/xmtp/RequestReceiver"
import type { TransactionStorage } from "../../src/core/storages/TransactionStorage"
import type { TokenTransaction } from "../../src/types/transactions"
import type {
  IncomingRequestInput,
  RequestStoreWrites,
  RequestTagBindingResolver,
  RequestTerminalStatus,
  StoredRequestView,
} from "../../src/xmtp/requestReceiverTypes"

interface ApplyCall {
  requestId: string
  status: RequestTerminalStatus
  txHash?: string
}

class FakeStore implements RequestStoreWrites {
  added: IncomingRequestInput[] = []
  applies: ApplyCall[] = []
  claims: { requestId: string; txHash: string }[] = []
  insertResult = true
  applyResult = true
  throwOnAdd = false
  rows: Record<string, StoredRequestView> = {}

  async findById(requestId: string): Promise<StoredRequestView | null> {
    return this.rows[requestId] ?? null
  }

  async recordFulfillmentClaim(requestId: string, txHash: string): Promise<void> {
    this.claims.push({ requestId, txHash })
  }

  async addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }> {
    if (this.throwOnAdd) throw new Error("storage down")
    this.added.push(input)
    return { inserted: this.insertResult }
  }

  async applyStatus(
    requestId: string,
    status: RequestTerminalStatus,
    txHash?: string,
  ): Promise<{ applied: boolean }> {
    this.applies.push({ requestId, status, txHash })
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

  it("applies a fulfilled signal with the tx hash", async () => {
    const store = new FakeStore()
    store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
    const result = await new RequestReceiver(store).process({
      content: {
        kind: "request-fulfilled",
        requestId: "req-1",
        fulfillmentTxHash: "0x" + "ab".repeat(32),
        networkId: "aztec-sandbox",
      },
    })
    expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
    expect(store.applies[0]).toEqual({
      requestId: "req-1",
      status: "fulfilled",
      txHash: "0x" + "ab".repeat(32),
    })
  })

  it("ignores a fulfilled signal with no matching row", async () => {
    const store = new FakeStore()
    store.applyResult = false
    const result = await new RequestReceiver(store).process({
      content: {
        kind: "request-fulfilled",
        requestId: "unknown",
        fulfillmentTxHash: "0x" + "cd".repeat(32),
        networkId: "aztec-sandbox",
      },
    })
    expect(result).toEqual({ status: "ignored", reason: "no-matching-request" })
  })

  it("applies a declined signal", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({
      content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
    })
    expect(result).toEqual({ status: "accepted", kind: "request-declined" })
    expect(store.applies[0].status).toBe("declined")
  })

  it("applies an accepted signal (pot-invite join)", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({
      content: { kind: "request-accepted", requestId: "req-1", networkId: "aztec-sandbox" },
    })
    expect(result).toEqual({ status: "accepted", kind: "request-accepted" })
    expect(store.applies[0].status).toBe("accepted")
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
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a request whose tag has no published binding", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({}))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a request when the DM peer is unresolvable", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({ content: requestContent, senderXmtpAddress: null })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("accepts a request whose binding matches the peer, case-insensitively", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xAlice" }))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddress: "0xALICE",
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
        senderXmtpAddress: "0xalice",
      })
      expect(result).toEqual({ status: "deferred", reason: "binding-resolver-unavailable" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a fulfilled flip from a peer not bound to the row's contactTag", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: {
          kind: "request-fulfilled",
          requestId: "req-1",
          fulfillmentTxHash: "0x" + "ab".repeat(32),
          networkId: "aztec-sandbox",
        },
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.applies).toHaveLength(0)
    })

    it("skips a declined flip from a peer not bound to the row's contactTag", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.applies).toHaveLength(0)
    })

    it("flips a fulfilled row when the peer matches the row's binding", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: {
          kind: "request-fulfilled",
          requestId: "req-1",
          fulfillmentTxHash: "0x" + "ab".repeat(32),
          networkId: "aztec-sandbox",
        },
        senderXmtpAddress: "0xALICE",
      })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.applies).toHaveLength(1)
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
        senderXmtpAddress: "0xalice",
      })
      expect(result).toEqual({ status: "ignored", reason: "no-matching-request" })
      expect(resolved).toBe(0)
      expect(store.applies).toHaveLength(0)
    })
  })

  describe("verification-gated fulfilment", () => {
    const noopLogger = { warn: () => undefined }

    const fulfilledContent = {
      kind: "request-fulfilled",
      requestId: "req-1",
      fulfillmentTxHash: TX,
      networkId: "aztec-sandbox",
    } as const

    const matchingTx = receiveTx()

    function outgoingRow(overrides: Partial<StoredRequestView> = {}): StoredRequestView {
      return {
        contactTag: "alice",
        direction: "outgoing",
        amount: 1,
        amountAtomic: "1000000",
        tokenDecimals: 6,
        tokenAddress: TOKEN,
        ...overrides,
      }
    }

    function txReads(opts: {
      tx?: TokenTransaction | null
      throws?: boolean
    }): Pick<TransactionStorage, "findByTxHash"> {
      return {
        findByTxHash: async () => {
          if (opts.throws) throw new Error("tx store down")
          return opts.tx ?? null
        },
      }
    }

    function bindingOf(map: Record<string, string | null>): RequestTagBindingResolver {
      return { resolveXmtpBinding: async (tag) => map[tag] ?? null }
    }

    it("flips the row when the cited tx is verified and satisfies the request", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        undefined,
        txReads({ tx: matchingTx }),
      )
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.applies[0]).toEqual({ requestId: "req-1", status: "fulfilled", txHash: TX })
      expect(store.claims).toHaveLength(0)
    })

    it("records a claim (no flip) when the tx is not verified yet", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(store, noopLogger, undefined, txReads({ tx: null }))
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.applies).toHaveLength(0)
      expect(store.claims[0]).toEqual({ requestId: "req-1", txHash: TX })
    })

    it("treats a non-receive row with the cited hash as unverified (claim only)", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        undefined,
        txReads({ tx: { ...receiveTx(), action: "send" } }),
      )
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.applies).toHaveLength(0)
      expect(store.claims).toHaveLength(1)
    })

    it("ignores when the verified tx amount is below the requested amount", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        undefined,
        txReads({ tx: receiveTx({ amount: 0.5 }) }),
      )
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "ignored", reason: "fulfillment-mismatch" })
      expect(store.applies).toHaveLength(0)
      expect(store.claims).toHaveLength(0)
    })

    it("ignores a fulfilled signal aimed at an incoming row", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow({ direction: "incoming" })
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        undefined,
        txReads({ tx: matchingTx }),
      )
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "ignored", reason: "not-outgoing" })
    })

    it("records a claim when the verified-transfer lookup throws (degrade, not defer)", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(store, noopLogger, undefined, txReads({ throws: true }))
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.claims).toHaveLength(1)
    })

    it("still binding-gates a contact row before verification", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        bindingOf({ alice: "0xalice" }),
        txReads({ tx: matchingTx }),
      )
      const result = await receiver.process({
        content: fulfilledContent,
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.applies).toHaveLength(0)
      expect(store.claims).toHaveLength(0)
    })

    it("lets an unbindable link row (empty contactTag) through to verification", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow({ contactTag: "" })
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        bindingOf({}),
        txReads({ tx: matchingTx }),
      )
      const result = await receiver.process({
        content: fulfilledContent,
        senderXmtpAddress: "0xanyone",
      })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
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
  })
})
