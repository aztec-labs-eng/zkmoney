import { describe, it, expect } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import { RequestReceiver } from "../../src/xmtp/RequestReceiver"
import type {
  IncomingRequestInput,
  RequestStoreWrites,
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
})
