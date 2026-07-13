import { describe, it, expect } from "vitest"
import { type AztecSendTransferContent } from "@obsidion/sdk"

import { TransferBroadcaster } from "../../src/xmtp/TransferBroadcaster"
import type {
  BroadcastInput,
  IXmtpSender,
} from "../../src/xmtp/types"

const PEER = "0xAbCDef0000000000000000000000000000001234"
const PEER_LOWER = PEER.toLowerCase()

const SAMPLE_TX_HASH = "0x00" + "ab".repeat(31)

function validInput(overrides: Partial<BroadcastInput> = {}): BroadcastInput {
  return {
    recipientXmtpAddress: PEER,
    senderTag: "alice",
    token: {
      address: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
      symbol: "BOLD",
      decimals: 6,
    },
    amountAtomic: "1000000",
    networkId: "aztec-sandbox",
    txHash: SAMPLE_TX_HASH,
    ...overrides,
  }
}

interface CanMessageCall {
  addresses: string[]
}
interface SendTransferCall {
  peerAddress: string
  content: AztecSendTransferContent
}

/**
 * Hand-rolled fake. Records every adapter call and lets each test pick how
 * `canMessage` / `sendTransfer` should resolve or reject.
 */
class FakeXmtpSender implements IXmtpSender {
  canMessageCalls: CanMessageCall[] = []
  sendTransferCalls: SendTransferCall[] = []

  /** If set, used instead of the default `{ [lower]: true }` response. */
  canMessageImpl?: (addresses: string[]) => Promise<Record<string, boolean>>
  /** If set, used instead of returning a synthetic message id. */
  sendTransferImpl?: (
    peerAddress: string,
    content: AztecSendTransferContent,
  ) => Promise<string>

  async canMessage(addresses: string[]): Promise<Record<string, boolean>> {
    this.canMessageCalls.push({ addresses })
    if (this.canMessageImpl) return this.canMessageImpl(addresses)
    return Object.fromEntries(addresses.map((a) => [a.toLowerCase(), true]))
  }

  async sendTransfer(
    peerAddress: string,
    content: AztecSendTransferContent,
  ): Promise<string> {
    this.sendTransferCalls.push({ peerAddress, content })
    if (this.sendTransferImpl) return this.sendTransferImpl(peerAddress, content)
    return "fake-message-id-1"
  }

  // Unused by the transfer broadcaster; present to satisfy IXmtpSender.
  async sendRequest(): Promise<string> {
    throw new Error("not implemented in this fake")
  }
}

describe("TransferBroadcaster.broadcast — happy path", () => {
  it("sends a 2.0 content payload with top-level txHash and returns the messageId", async () => {
    const fake = new FakeXmtpSender()
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(validInput())

    expect(result.status).toBe("sent")
    if (result.status === "sent") {
      expect(result.messageId).toBe("fake-message-id-1")
    }
    expect(fake.canMessageCalls).toEqual([{ addresses: [PEER] }])
    expect(fake.sendTransferCalls).toHaveLength(1)

    const [{ peerAddress, content }] = fake.sendTransferCalls
    expect(peerAddress).toBe(PEER)
    expect(content.senderTag).toBe("alice")
    expect(content.amount).toBe("1000000")
    expect(content.txHash).toBe(SAMPLE_TX_HASH)
    // offchainEvent was removed from the 2.0 schema; broadcaster never emits it.
    expect("offchainEvent" in content).toBe(false)
  })
})

describe("TransferBroadcaster.broadcast — skip paths", () => {
  it("skips with no-xmtp-address when recipientXmtpAddress is null", async () => {
    const fake = new FakeXmtpSender()
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(validInput({ recipientXmtpAddress: null }))

    expect(result).toEqual({ status: "skipped", reason: "no-xmtp-address" })
    expect(fake.canMessageCalls).toHaveLength(0)
    expect(fake.sendTransferCalls).toHaveLength(0)
  })

  it("skips with no-xmtp-address when recipientXmtpAddress is undefined", async () => {
    const fake = new FakeXmtpSender()
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(
      validInput({ recipientXmtpAddress: undefined }),
    )

    expect(result).toEqual({ status: "skipped", reason: "no-xmtp-address" })
    expect(fake.canMessageCalls).toHaveLength(0)
  })

  it("skips with no-xmtp-address when recipientXmtpAddress is empty/whitespace", async () => {
    const fake = new FakeXmtpSender()
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(validInput({ recipientXmtpAddress: "   " }))

    expect(result).toEqual({ status: "skipped", reason: "no-xmtp-address" })
    expect(fake.canMessageCalls).toHaveLength(0)
  })

  it("skips with recipient-not-reachable when canMessage returns false", async () => {
    const fake = new FakeXmtpSender()
    fake.canMessageImpl = async () => ({ [PEER_LOWER]: false })
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(validInput())

    expect(result).toEqual({ status: "skipped", reason: "recipient-not-reachable" })
    expect(fake.canMessageCalls).toHaveLength(1)
    expect(fake.sendTransferCalls).toHaveLength(0)
  })

  it("accepts reachability map keyed by uppercase address (no normalization on the adapter side)", async () => {
    const fake = new FakeXmtpSender()
    fake.canMessageImpl = async () => ({ [PEER]: true }) // keyed by the original-case address
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(validInput())

    expect(result.status).toBe("sent")
  })
})

describe("TransferBroadcaster.broadcast — failure paths", () => {
  it("returns failed (not skipped) when canMessage throws", async () => {
    const fake = new FakeXmtpSender()
    fake.canMessageImpl = async () => {
      throw new Error("client not ready")
    }
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(validInput())

    expect(result.status).toBe("failed")
    if (result.status === "failed") {
      expect(result.reason).toBe("client not ready")
      expect(result.cause).toBeInstanceOf(Error)
    }
    expect(fake.sendTransferCalls).toHaveLength(0)
  })

  it("returns failed when sendTransfer throws", async () => {
    const fake = new FakeXmtpSender()
    fake.sendTransferImpl = async () => {
      throw new Error("xmtp network down")
    }
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(validInput())

    expect(result.status).toBe("failed")
    if (result.status === "failed") {
      expect(result.reason).toBe("xmtp network down")
      expect(result.cause).toBeInstanceOf(Error)
    }
  })

  it("returns failed with stringified cause when adapter throws a non-Error", async () => {
    const fake = new FakeXmtpSender()
    fake.canMessageImpl = async () => {
      // eslint-disable-next-line no-throw-literal
      throw "raw string failure"
    }
    const broadcaster = new TransferBroadcaster(fake)

    const result = await broadcaster.broadcast(validInput())

    expect(result.status).toBe("failed")
    if (result.status === "failed") {
      expect(result.reason).toBe("raw string failure")
      expect(result.cause).toBe("raw string failure")
    }
  })

  it("returns failed when the builder rejects the input (schema validation)", async () => {
    const fake = new FakeXmtpSender()
    const broadcaster = new TransferBroadcaster(fake)

    // Empty senderTag violates the schema's `.min(1)` constraint.
    const result = await broadcaster.broadcast(validInput({ senderTag: "" }))

    expect(result.status).toBe("failed")
    expect(fake.sendTransferCalls).toHaveLength(0)
  })

  it("never throws — every error path returns a BroadcastStatus", async () => {
    const fake = new FakeXmtpSender()
    fake.canMessageImpl = async () => {
      throw new Error("boom")
    }
    const broadcaster = new TransferBroadcaster(fake)

    // If this resolves at all, the broadcaster honored the no-throw contract.
    await expect(broadcaster.broadcast(validInput())).resolves.toMatchObject({
      status: "failed",
    })
  })
})

describe("TransferBroadcaster.broadcast — repeat invocation", () => {
  it("calls the adapter every time (no internal dedup)", async () => {
    const fake = new FakeXmtpSender()
    let counter = 0
    fake.sendTransferImpl = async () => `id-${++counter}`
    const broadcaster = new TransferBroadcaster(fake)

    const a = await broadcaster.broadcast(validInput())
    const b = await broadcaster.broadcast(validInput())

    expect(a.status).toBe("sent")
    expect(b.status).toBe("sent")
    if (a.status === "sent" && b.status === "sent") {
      expect(a.messageId).toBe("id-1")
      expect(b.messageId).toBe("id-2")
    }
    expect(fake.sendTransferCalls).toHaveLength(2)
  })
})
