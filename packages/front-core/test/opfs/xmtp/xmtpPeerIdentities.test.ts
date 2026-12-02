import { describe, expect, it, vi } from "vitest"
import { ConsentState, IdentifierKind } from "@xmtp/browser-sdk"
import { createXmtpCursors } from "../../../src/engine/messaging/xmtpCursors"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { WebXmtpClient } from "../../../src/opfs/xmtp/WebXmtpClient"
import { XmtpInboxReceiverDriver, type RequestReceiverLike } from "../../../src/xmtp/inboxDriver"

const messagingIdentity = {
  identifierKind: IdentifierKind.Ethereum,
  identifier: "0x1111111111111111111111111111111111111111",
}
const bootstrapIdentity = {
  identifierKind: IdentifierKind.Ethereum,
  identifier: "0x2222222222222222222222222222222222222222",
}

type Conversation = Parameters<WebXmtpClient["getDmPeerAddresses"]>[0]

function fixture(cached: (typeof messagingIdentity)[], current: (typeof messagingIdentity)[]) {
  const preferences = {
    getInboxStates: vi.fn(async () => [{ accountIdentifiers: cached }]),
    fetchInboxStates: vi.fn(async () => [{ accountIdentifiers: current }]),
  }
  const client: WebXmtpClient = Object.assign(Object.create(WebXmtpClient.prototype), {
    client: { preferences },
  })
  const peer = {
    native: { peerInboxId: async () => "peer-inbox" },
  } as unknown as Conversation
  return { client, peer, preferences }
}

describe("WebXmtpClient.getDmPeerAddresses", () => {
  it("includes the bootstrap identity linked after the peer inbox was cached", async () => {
    const { client, peer, preferences } = fixture(
      [messagingIdentity],
      [messagingIdentity, bootstrapIdentity],
    )

    expect(await client.getDmPeerAddresses(peer)).toEqual([
      messagingIdentity.identifier,
      bootstrapIdentity.identifier,
    ])
    expect(preferences.fetchInboxStates).toHaveBeenCalledWith(["peer-inbox"])
    expect(preferences.getInboxStates).not.toHaveBeenCalled()
  })

  it("rejects when refreshing fails, without falling back to the cache", async () => {
    const { client, peer, preferences } = fixture([messagingIdentity, bootstrapIdentity], [])
    const failure = new Error("network unavailable")
    preferences.fetchInboxStates.mockRejectedValue(failure)

    await expect(client.getDmPeerAddresses(peer)).rejects.toBe(failure)
    expect(preferences.fetchInboxStates).toHaveBeenCalledTimes(1)
    expect(preferences.getInboxStates).not.toHaveBeenCalled()
  })

  it("returns no identities for a conversation with no peer inbox", async () => {
    const { client, preferences } = fixture([messagingIdentity], [messagingIdentity])
    const group = { native: {} } as unknown as Conversation

    expect(await client.getDmPeerAddresses(group)).toEqual([])
    expect(preferences.fetchInboxStates).not.toHaveBeenCalled()
  })

  it("returns no identities for a DM with no peer inbox id", async () => {
    const { client, preferences } = fixture([messagingIdentity], [messagingIdentity])
    const dm = { native: { peerInboxId: async () => "" } } as unknown as Conversation

    expect(await client.getDmPeerAddresses(dm)).toEqual([])
    expect(preferences.fetchInboxStates).not.toHaveBeenCalled()
  })

  it("lets the inbox driver hold a request whose sender it can't read, and deliver it on a later cycle", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const request = {
      id: "r1",
      sentAtNs: 100n,
      conversationId: "convA",
      contentType: {
        authorityId: "obsidion.xyz",
        typeId: "payment-request",
        versionMajor: 1,
        versionMinor: 0,
      },
      content: {
        kind: "request",
        requestId: "r1",
        requesterTag: "alice",
        amountAtomic: "1",
        token: `0x${"11".repeat(32)}`,
        decimals: 6,
        networkId: "aztec-dev",
      },
    }
    const dm = {
      id: "convA",
      consentState: async () => ConsentState.Allowed,
      sync: async () => undefined,
      messages: async ({ sentAfterNs }: { sentAfterNs: bigint }) =>
        request.sentAtNs > sentAfterNs ? [request] : [],
      peerInboxId: async () => "peer-inbox",
    }
    const { client, preferences } = fixture([], [messagingIdentity])
    preferences.fetchInboxStates.mockRejectedValueOnce(new Error("network unavailable"))
    Object.assign((client as unknown as { client: object }).client, {
      isReady: true,
      installationId: "install-A",
      conversations: {
        sync: async () => undefined,
        syncAll: async () => undefined,
        list: async () => [dm],
        getConversationById: async () => dm,
      },
    })
    // The binding gate: a request with no sender to bind is ignored, never presented again.
    const accepted: string[] = []
    const requestReceiver: RequestReceiverLike = {
      process: async (input) => {
        if (!input.senderXmtpAddresses.includes(messagingIdentity.identifier))
          return { status: "ignored", reason: "sender-binding-mismatch" }
        accepted.push(input.content.requestId)
        return { status: "accepted", kind: "request" }
      },
    }
    const driver = new XmtpInboxReceiverDriver({
      xmtp: client,
      requestReceiver,
      currentAccount: async () => ({ tag: "self", l2Address: "0xself", rollupId: "0xrollup" }),
      cursors: createXmtpCursors({ db: openDatabase(memoryBackend()) }),
      logger: { log: () => {}, warn: () => {} },
    })

    await driver.pollOnce()
    expect(accepted).toEqual([])

    await driver.pollOnce()
    expect(accepted).toEqual(["r1"])
    expect(warn).toHaveBeenCalledWith(
      "[messaging.failed]",
      expect.objectContaining({ code: "messaging.failed", detail: "r1" }),
    )
    warn.mockRestore()
  })
})
