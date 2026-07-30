import { describe, it, expect } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import { RequestReceiver } from "../../src/xmtp/RequestReceiver"
import type {
  IncomingRequestInput,
  RequestStoreWrites,
  RequestTagBindingResolver,
  RequestTerminalStatus,
} from "../../src/xmtp/requestReceiverTypes"

interface ApplyCall {
  requestId: string
  status: RequestTerminalStatus
  txHash?: string
}

class FakeStore implements RequestStoreWrites {
  added: IncomingRequestInput[] = []
  applies: ApplyCall[] = []
  insertResult = true
  applyResult = true
  throwOnAdd = false
  rows: Record<string, { contactTag: string }> = {}

  async findById(requestId: string): Promise<{ contactTag: string } | null> {
    return this.rows[requestId] ?? null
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

const requestContent: AztecPaymentRequestContent = {
  kind: "request",
  requestId: "req-1",
  requesterTag: "alice",
  amountAtomic: "1000000",
  token: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
  tokenSymbol: "BOLD",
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
      store.rows["req-1"] = { contactTag: "alice" }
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
      store.rows["req-1"] = { contactTag: "alice" }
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
      store.rows["req-1"] = { contactTag: "alice" }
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
})
