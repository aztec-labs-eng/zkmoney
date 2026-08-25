import { describe, it, expect } from "vitest"
import type { AztecPaymentRequestContent, AztecSendTransferContent } from "@obsidion/sdk"

import { RequestBroadcaster } from "../../src/xmtp/RequestBroadcaster"
import type { IXmtpSender } from "../../src/xmtp/types"

const PEER = "0xAbCDef0000000000000000000000000000001234"

interface SendRequestCall {
  peerAddress: string
  content: AztecPaymentRequestContent
}

/** Hand-rolled fake recording every adapter call. */
class FakeXmtpSender implements IXmtpSender {
  canMessageCalls: string[][] = []
  sendRequestCalls: SendRequestCall[] = []

  canMessageImpl?: (addresses: string[]) => Promise<Record<string, boolean>>
  sendRequestImpl?: (peerAddress: string, content: AztecPaymentRequestContent) => Promise<string>

  async canMessage(addresses: string[]): Promise<Record<string, boolean>> {
    this.canMessageCalls.push(addresses)
    if (this.canMessageImpl) return this.canMessageImpl(addresses)
    return Object.fromEntries(addresses.map((a) => [a.toLowerCase(), true]))
  }

  async sendTransfer(_peer: string, _content: AztecSendTransferContent): Promise<string> {
    throw new Error("not used")
  }

  async sendRequest(peerAddress: string, content: AztecPaymentRequestContent): Promise<string> {
    this.sendRequestCalls.push({ peerAddress, content })
    if (this.sendRequestImpl) return this.sendRequestImpl(peerAddress, content)
    return "fake-msg-1"
  }
}

const token = {
  address: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
  symbol: "DAI",
  decimals: 6,
}

function announceInput(overrides: Record<string, unknown> = {}) {
  return {
    recipientXmtpAddress: PEER,
    requestId: "req-1",
    requesterTag: "alice",
    amountAtomic: "1000000",
    token,
    networkId: "aztec-sandbox",
    ...overrides,
  }
}

describe("RequestBroadcaster.announce", () => {
  it("builds a request payload and returns the messageId", async () => {
    const fake = new FakeXmtpSender()
    const result = await new RequestBroadcaster(fake).announce(announceInput({ note: "lunch" }))

    expect(result).toEqual({ status: "sent", messageId: "fake-msg-1" })
    expect(fake.sendRequestCalls).toHaveLength(1)
    const { content } = fake.sendRequestCalls[0]
    expect(content.kind).toBe("request")
    if (content.kind === "request") {
      expect(content.requestId).toBe("req-1")
      expect(content.requesterTag).toBe("alice")
      expect(content.amountAtomic).toBe("1000000")
      expect(content.note).toBe("lunch")
    }
  })

  it("skips when no recipient address", async () => {
    const fake = new FakeXmtpSender()
    const result = await new RequestBroadcaster(fake).announce(
      announceInput({ recipientXmtpAddress: null }),
    )
    expect(result).toEqual({ status: "skipped", reason: "no-xmtp-address" })
    expect(fake.sendRequestCalls).toHaveLength(0)
  })

  it("skips when the recipient is unreachable", async () => {
    const fake = new FakeXmtpSender()
    fake.canMessageImpl = async () => ({ [PEER.toLowerCase()]: false })
    const result = await new RequestBroadcaster(fake).announce(announceInput())
    expect(result).toEqual({ status: "skipped", reason: "recipient-not-reachable" })
  })

  it("maps a canMessage throw to failed", async () => {
    const fake = new FakeXmtpSender()
    fake.canMessageImpl = async () => {
      throw new Error("network down")
    }
    const result = await new RequestBroadcaster(fake).announce(announceInput())
    expect(result.status).toBe("failed")
  })

  it("maps a sendRequest throw to failed", async () => {
    const fake = new FakeXmtpSender()
    fake.sendRequestImpl = async () => {
      throw new Error("send failed")
    }
    const result = await new RequestBroadcaster(fake).announce(announceInput())
    expect(result.status).toBe("failed")
  })
})

describe("RequestBroadcaster.signalFulfilled / signalDeclined", () => {
  it("sends a fulfilled signal with the tx hash", async () => {
    const fake = new FakeXmtpSender()
    const result = await new RequestBroadcaster(fake).signalFulfilled({
      recipientXmtpAddress: PEER,
      requestId: "req-1",
      fulfillmentTxHash: "0x" + "ab".repeat(32),
      networkId: "aztec-sandbox",
    })
    expect(result.status).toBe("sent")
    const { content } = fake.sendRequestCalls[0]
    expect(content.kind).toBe("request-fulfilled")
    if (content.kind === "request-fulfilled") expect(content.requestId).toBe("req-1")
  })

  it("sends a declined signal", async () => {
    const fake = new FakeXmtpSender()
    const result = await new RequestBroadcaster(fake).signalDeclined({
      recipientXmtpAddress: PEER,
      requestId: "req-1",
      networkId: "aztec-sandbox",
    })
    expect(result.status).toBe("sent")
    expect(fake.sendRequestCalls[0].content.kind).toBe("request-declined")
  })
})

describe("RequestBroadcaster pot extensions", () => {
  const HEX64 = "0x" + "ab".repeat(64)

  it("signalAccepted carries the joiner's signing pubkey", async () => {
    const fake = new FakeXmtpSender()
    const result = await new RequestBroadcaster(fake).signalAccepted({
      recipientXmtpAddress: PEER,
      requestId: "pot-invite-d1-bob",
      networkId: "aztec-sandbox",
      signingPubkey: HEX64,
    })
    expect(result).toEqual({ status: "sent", messageId: "fake-msg-1" })
    expect(fake.sendRequestCalls[0].content).toMatchObject({
      kind: "request-accepted",
      signingPubkey: HEX64,
    })
  })

  it("signalAccepted carries the joiner's own account address", async () => {
    const fake = new FakeXmtpSender()
    const joinerL2Address = "0x" + "cd".repeat(32)
    const result = await new RequestBroadcaster(fake).signalAccepted({
      recipientXmtpAddress: PEER,
      requestId: "pot-invite-d1-bob",
      networkId: "aztec-sandbox",
      signingPubkey: HEX64,
      joinerTag: "bob",
      joinerL2Address,
    })
    expect(result).toMatchObject({ status: "sent" })
    expect(fake.sendRequestCalls[0].content).toMatchObject({ joinerTag: "bob", joinerL2Address })
  })

  it("announce carries the invite's payout mode", async () => {
    const fake = new FakeXmtpSender()
    await new RequestBroadcaster(fake).announce(
      announceInput({ invite: "split-pot", potMode: "creator-only" }),
    )
    expect(fake.sendRequestCalls[0].content).toMatchObject({ potMode: "creator-only" })
  })

  it("broadcastPotSignature builds the pot-signature payload; a malformed one fails, never throws", async () => {
    const fake = new FakeXmtpSender()
    const input = {
      recipientXmtpAddress: PEER,
      potAddress: "0x" + "11".repeat(32),
      networkId: "aztec-sandbox",
      proposalHash: "0x" + "22".repeat(32),
      amountsAtomic: ["100", 400n],
      memberIndex: 0,
      senderTag: "alice",
      signature: HEX64,
    }
    expect(await new RequestBroadcaster(fake).broadcastPotSignature(input)).toEqual({
      status: "sent",
      messageId: "fake-msg-1",
    })
    expect(fake.sendRequestCalls[0].content).toMatchObject({
      kind: "pot-signature",
      amountsAtomic: ["100", "400"],
      memberIndex: 0,
      senderTag: "alice",
    })
    const bad = await new RequestBroadcaster(fake).broadcastPotSignature({
      ...input,
      signature: "0x1234",
    })
    expect(bad.status).toBe("failed")
  })
})
