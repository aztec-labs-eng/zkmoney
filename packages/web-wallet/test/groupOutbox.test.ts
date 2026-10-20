import { afterEach, describe, expect, it, vi } from "vitest"
import type { IXmtpSender } from "@obsidion/front-core"

vi.mock("../src/platform/storage/WebStorageAdapter", () => {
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
vi.mock("../src/features/contacts/requestActions", () => ({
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
  const sender: IXmtpSender & { sendConnectBack: () => Promise<{ ok: boolean }> } = {
    canMessage: async ([address]) => ({ [address!]: true }),
    sendRequest: async (to) => {
      sent.push(to)
      return "id"
    },
    sendConnectBack: async () => ({ ok: true }),
  }
  return { sender, sent }
}

afterEach(async () => {
  const { setXmtpSender, setXmtpUiState } = await import("../src/platform/xmtp/xmtpLifecycle")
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
      const { broadcastMessage } = await import("../src/features/group/groupBroadcast")
      const { messageOutbox, startOutboxFlusher } = await import(
        "../src/features/group/messageOutbox"
      )
      const { setXmtpSender, setXmtpUiState } = await import("../src/platform/xmtp/xmtpLifecycle")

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
      const { broadcastMessage } = await import("../src/features/group/groupBroadcast")
      const { messageOutbox } = await import("../src/features/group/messageOutbox")
      const { setXmtpSender } = await import("../src/platform/xmtp/xmtpLifecycle")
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
