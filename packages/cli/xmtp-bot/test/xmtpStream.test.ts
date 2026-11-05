import { describe, expect, it } from "vitest"
import type { Client, DecodedMessage } from "@xmtp/node-sdk"
import { ConnectBackContentTypeId } from "@obsidion/sdk"
import { streamAllMessages, type StreamHandlers } from "../src/xmtp.ts"

/** A client whose stream hands each message straight to the subscriber. */
function fakeClient() {
  let push: ((msg: DecodedMessage<unknown>) => void) | undefined
  const client = {
    inboxId: "bot-inbox",
    conversations: {
      sync: async () => {},
      streamAllMessages: async (opts: { onValue: (msg: DecodedMessage<unknown>) => void }) => {
        push = opts.onValue
        return { end: async () => {} }
      },
    },
  }
  const deliver = (senderInboxId: string, content: unknown) =>
    push!({
      senderInboxId,
      contentType: ConnectBackContentTypeId,
      content,
      sentAt: new Date(0),
    } as unknown as DecodedMessage<unknown>)
  return { client: client as unknown as Client<unknown>, deliver }
}

describe("streamAllMessages", () => {
  it("hands a scanner's connect-back to handshake-generate and skips the bot's own", async () => {
    const { client, deliver } = fakeClient()
    const received: string[] = []
    const handlers: StreamHandlers = {
      onText: () => {},
      onUnknown: () => {},
      onConnectBack: (msg) => received.push(`${msg.senderInboxId}:${msg.content.uuid}`),
    }
    await streamAllMessages(client, handlers)

    deliver("bot-inbox", { version: 1, uuid: "own" })
    deliver("scanner-inbox", { version: 1, uuid: "u1", tag: "bob" })

    expect(received).toEqual(["scanner-inbox:u1"])
  })
})
