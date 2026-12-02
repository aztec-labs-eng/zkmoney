import { describe, expect, it, vi } from "vitest"
import type { InboxConversation } from "@obsidion/front-core/headless"
import { NodeXmtpClient } from "../src/pipeline/nodeXmtpClient"

function fixture() {
  const getInboxStates = vi.fn(async () => [
    {
      identifiers: [
        { identifierKind: 0, identifier: "0x1111111111111111111111111111111111111111" },
      ],
    },
  ])
  const client = new NodeXmtpClient({ preferences: { getInboxStates } } as never, "0xself")
  return { client, getInboxStates }
}

describe("NodeXmtpClient.getDmPeerAddresses", () => {
  it("rejects when the peer inbox can't be read", async () => {
    const { client, getInboxStates } = fixture()
    const failure = new Error("network unavailable")
    getInboxStates.mockRejectedValue(failure)
    const dm = { native: { peerInboxId: "peer-inbox" } } as unknown as InboxConversation

    await expect(client.getDmPeerAddresses(dm)).rejects.toBe(failure)
    expect(getInboxStates).toHaveBeenCalledWith(["peer-inbox"])
  })

  it("returns no identities for a conversation with no peer inbox", async () => {
    const { client, getInboxStates } = fixture()
    const group = { native: {} } as unknown as InboxConversation

    expect(await client.getDmPeerAddresses(group)).toEqual([])
    expect(getInboxStates).not.toHaveBeenCalled()
  })
})
