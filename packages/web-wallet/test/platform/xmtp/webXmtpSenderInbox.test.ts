import { describe, expect, it } from "vitest"
import { WebXmtpClient } from "../../../src/platform/xmtp/WebXmtpClient"

function fixture(inboxId: string | undefined) {
  const decoded = {
    id: "m1",
    sentAtNs: 5n,
    contentType: {
      authorityId: "obsidion.xyz",
      typeId: "payment-request",
      versionMajor: 1,
      versionMinor: 0,
    },
    content: { kind: "request" },
    conversationId: "conv-1",
    senderInboxId: "inbox-alice",
  }
  const client: WebXmtpClient = Object.assign(Object.create(WebXmtpClient.prototype), {
    client: { inboxId },
  })
  const conversation = {
    id: "conv-1",
    native: { messages: async () => [decoded] },
  } as unknown as Parameters<WebXmtpClient["messagesAfterLocal"]>[0]
  return { client, conversation }
}

describe("WebXmtpClient sender inbox", () => {
  it("carries the SDK's authenticated sender inbox on every message", async () => {
    const { client, conversation } = fixture("inbox-alice")
    const [message] = await client.messagesAfterLocal(conversation, 0n)
    expect(message).toMatchObject({
      id: "m1",
      senderInboxId: "inbox-alice",
      contentTypeId: "obsidion.xyz/payment-request:1.0",
      topic: "conv-1",
    })
  })

  it("exposes this account's own inbox, null before the client has one", () => {
    expect(fixture("inbox-alice").client.inboxId).toBe("inbox-alice")
    expect(fixture(undefined).client.inboxId).toBeNull()
  })
})
