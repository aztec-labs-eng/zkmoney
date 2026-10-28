import { afterEach, describe, expect, it, vi } from "vitest"
import type { IXmtpSender } from "@obsidion/front-core"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

vi.mock("../../../src/platform/storage/WebStorageAdapter", () => {
  const map = new Map<string, string>()
  return {
    webStorage: {
      getItem: async (key: string) => map.get(key) ?? null,
      setItem: async (key: string, value: string) => void map.set(key, value),
      removeItem: async (key: string) => void map.delete(key),
      clear: async () => map.clear(),
    },
  }
})
vi.mock("../../../src/features/contacts/requestActions", () => ({
  resolveXmtpAddress: async (tag: string) => `0x${tag}`,
}))

const message = {
  groupId: "g1",
  id: "m1",
  text: "hello",
  sentBy: "alice",
  sentAt: 1_700_000_000_000,
  signature: "0x" + "11".repeat(64),
}

function fakeSender() {
  const sent: string[] = []
  const contents: AztecPaymentRequestContent[] = []
  const sender: IXmtpSender & { sendConnectBack: () => Promise<{ ok: boolean }> } = {
    canMessage: async ([address]) => ({ [address!]: true }),
    sendRequest: async (to, content) => {
      sent.push(to)
      contents.push(content)
      return "id"
    },
    sendConnectBack: async () => ({ ok: true }),
  }
  return { sender, sent, contents }
}

const TOKEN = { address: `0x${"aa".repeat(32)}`, symbol: "DAI", decimals: 18 }

afterEach(async () => {
  const { setXmtpSender, setXmtpUiState } = await import("../../../src/platform/xmtp/xmtpLifecycle")
  setXmtpSender(null)
  setXmtpUiState("off")
})

describe("group outbox", () => {
  it(
    "queues a message sent before messaging starts and sends it once this tab leads",
    {
      timeout: 240_000,
    },
    async () => {
      const { broadcastMessage } = await import("../../../src/features/group/groupBroadcast")
      const { messageOutbox, startOutboxFlusher } = await import(
        "../../../src/features/group/messageOutbox"
      )
      const { setXmtpSender, setXmtpUiState } = await import("../../../src/platform/xmtp/xmtpLifecycle")

      expect(await broadcastMessage(["bob", "carol"], message)).toEqual([
        { tag: "bob", delivered: false },
        { tag: "carol", delivered: false },
      ])
      expect(await messageOutbox.pendingRefs()).toEqual(new Set([message.signature]))

      const stop = startOutboxFlusher()
      const { sender, sent } = fakeSender()
      setXmtpSender(sender)
      setXmtpUiState("leader")
      await vi.waitFor(async () => expect(await messageOutbox.list()).toEqual([]))
      expect(sent.sort()).toEqual(["0xbob", "0xcarol"])
      stop()
    },
  )

  it(
    "sends at once without queueing when the member can be reached",
    {
      timeout: 240_000,
    },
    async () => {
      const { broadcastMessage } = await import("../../../src/features/group/groupBroadcast")
      const { messageOutbox } = await import("../../../src/features/group/messageOutbox")
      const { setXmtpSender } = await import("../../../src/platform/xmtp/xmtpLifecycle")
      const { sender, sent } = fakeSender()
      setXmtpSender(sender)
      expect(await broadcastMessage(["bob"], { ...message, id: "m2" })).toEqual([
        { tag: "bob", delivered: true },
      ])
      expect(sent).toEqual(["0xbob"])
      expect(await messageOutbox.list()).toEqual([])
    },
  )
})

/** What a screen reads at the tap, right after a page load: no messaging in this tab yet. */
async function railBeforeMessaging() {
  const { sendOrQueue } = await import("../../../src/features/group/messageOutbox")
  const { getRequestBroadcaster } = await import("../../../src/platform/xmtp/xmtpLifecycle")
  const { resolveXmtpAddress } = await import("../../../src/features/contacts/requestActions")
  return {
    broadcaster: getRequestBroadcaster(),
    sendOrQueue,
    resolveXmtpAddress,
    requesterTag: "alice",
    networkId: "net",
    token: TOKEN,
  }
}

/** Messaging starts in this tab. Resolves to what went out to bob. */
async function messagingStarts(): Promise<AztecPaymentRequestContent | undefined> {
  const { startOutboxFlusher } = await import("../../../src/features/group/messageOutbox")
  const { setXmtpSender, setXmtpUiState } = await import("../../../src/platform/xmtp/xmtpLifecycle")
  const stop = startOutboxFlusher()
  const { sender, sent, contents } = fakeSender()
  setXmtpSender(sender)
  setXmtpUiState("leader")
  try {
    await vi.waitFor(() => expect(sent).toEqual(["0xbob"]))
    return contents[0]
  } finally {
    stop()
  }
}

const addIfAbsent = async () => ({ inserted: true })

describe("a message made before messaging starts", () => {
  it("sends a group invite once this tab leads", { timeout: 240_000 }, async () => {
    const { sendGroupInvites } = await import("../../../src/features/group/groupInvites")
    const group = {
      groupId: "g2",
      name: "Ski trip",
      members: [{ tag: "alice" }, { tag: "bob" }],
      role: "created" as const,
      createdAt: 1,
    }
    const rail = await railBeforeMessaging()
    await sendGroupInvites(group, { ...rail, store: { addIfAbsent }, origin: "https://w" })
    expect(await messagingStarts()).toMatchObject({
      kind: "request",
      requestId: "pot-invite-g2-bob",
      invite: "split-pot",
      potKind: "group",
      potName: "Ski trip",
    })
  })

  it("sends a pot invite once this tab leads", { timeout: 240_000 }, async () => {
    const { sendPotInvites } = await import("../../../src/features/paylink/splitShare")
    const bob = { tag: "bob", name: "Bob", address: "0xb" }
    await sendPotInvites("d2", [bob], 2, {
      ...(await railBeforeMessaging()),
      store: { addIfAbsent },
    })
    expect(await messagingStarts()).toMatchObject({
      kind: "request",
      requestId: "pot-invite-d2-bob",
      invite: "split-pot",
      potKind: "pot",
    })
  })

  it("sends a created pot's link once this tab leads", { timeout: 240_000 }, async () => {
    const { sharePotWithMembers } = await import("../../../src/features/paylink/splitShare")
    const bob = { tag: "bob", name: "Bob", address: "0xb" }
    await sharePotWithMembers("d3", [bob], "https://w/link#pot", 2, await railBeforeMessaging())
    expect(await messagingStarts()).toMatchObject({
      kind: "request",
      requestId: "pot-link-d3",
      link: "https://w/link#pot",
    })
  })
})
