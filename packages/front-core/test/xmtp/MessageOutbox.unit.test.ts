import { describe, expect, it } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"
import {
  MAX_OUTBOX,
  MESSAGE_OUTBOX_STORAGE_KEY,
  MessageOutbox,
  OUTBOX_TTL_MS,
  type OutboxRoute,
} from "../../src/xmtp/MessageOutbox"
import type { IXmtpSender } from "../../src/xmtp/types"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const message = (id: string, text = "hello") =>
  ({
    kind: "group-message",
    requestId: id,
    text,
    signature: `0x${id}`,
  } as unknown as AztecPaymentRequestContent)

const ADDRESS: Record<string, string> = { bob: "0xB0B", carol: "0xCA401" }

/** A client that reaches only the members in `reachable` and records what it sent. */
function client(reachable: Set<string>) {
  const sent: { to: string; id: string }[] = []
  const sender: IXmtpSender = {
    canMessage: async ([address]) => ({ [address!.toLowerCase()]: reachable.has(address!) }),
    sendRequest: async (to, content) => {
      sent.push({ to, id: (content as { requestId: string }).requestId })
      return "msg"
    },
  }
  return { sender, sent }
}

const routeOf = (sender: IXmtpSender | null): OutboxRoute => ({
  sender,
  resolveAddress: async (tag) => ADDRESS[tag] ?? null,
})

describe("MessageOutbox", () => {
  it("queues for every member when there is no client yet, and sends once there is", async () => {
    const outbox = new MessageOutbox(new InMemoryStorageAdapter())
    expect(await outbox.send(routeOf(null), "0xm1", ["bob", "carol"], message("m1"))).toEqual([
      { tag: "bob", delivered: false },
      { tag: "carol", delivered: false },
    ])
    expect(await outbox.pendingRefs()).toEqual(new Set(["0xm1"]))

    const { sender, sent } = client(new Set(["0xB0B", "0xCA401"]))
    expect(await outbox.flush(routeOf(sender))).toBe(2)
    expect(sent.map((s) => s.to).sort()).toEqual(["0xB0B", "0xCA401"])
    expect(await outbox.list()).toEqual([])
  })

  it("keeps a member who cannot be messaged yet until they can", async () => {
    const outbox = new MessageOutbox(new InMemoryStorageAdapter())
    const reachable = new Set(["0xB0B"])
    const { sender, sent } = client(reachable)
    expect(await outbox.send(routeOf(sender), "0xm1", ["bob", "carol"], message("m1"))).toEqual([
      { tag: "bob", delivered: true },
      { tag: "carol", delivered: false },
    ])
    expect((await outbox.list()).map((e) => e.recipientTag)).toEqual(["carol"])

    expect(await outbox.flush(routeOf(sender))).toBe(0)
    reachable.add("0xCA401")
    expect(await outbox.flush(routeOf(sender))).toBe(1)
    expect(sent.filter((s) => s.to === "0xCA401")).toHaveLength(1)
    expect(await outbox.pendingRefs()).toEqual(new Set())
  })

  it("holds one entry per message and member, and drops it once a direct send lands", async () => {
    const outbox = new MessageOutbox(new InMemoryStorageAdapter())
    await outbox.send(routeOf(null), "0xm1", ["bob"], message("m1"))
    await outbox.send(routeOf(null), "0xm1", ["bob"], message("m1", "edited"))
    const rows = await outbox.list()
    expect(rows).toHaveLength(1)
    expect((rows[0]!.content as unknown as { text: string }).text).toBe("edited")

    const { sender } = client(new Set(["0xB0B"]))
    await outbox.send(routeOf(sender), "0xm1", ["bob"], message("m1", "edited"))
    expect(await outbox.list()).toEqual([])
  })

  it("tells subscribers about every change", async () => {
    const outbox = new MessageOutbox(new InMemoryStorageAdapter())
    let calls = 0
    const stop = outbox.subscribe(() => calls++)
    await outbox.send(routeOf(null), "0xm1", ["bob"], message("m1"))
    await outbox.flush(routeOf(client(new Set(["0xB0B"])).sender))
    expect(calls).toBe(2)
    stop()
  })

  it("does nothing on a flush without a client", async () => {
    const outbox = new MessageOutbox(new InMemoryStorageAdapter())
    await outbox.send(routeOf(null), "0xm1", ["bob"], message("m1"))
    expect(await outbox.flush(routeOf(null))).toBe(0)
    expect(await outbox.list()).toHaveLength(1)
  })

  it("expires old entries and keeps the newest past the cap", async () => {
    let now = 1_000
    const storage = new InMemoryStorageAdapter()
    const outbox = new MessageOutbox(storage, () => now)
    await outbox.send(routeOf(null), "0xold", ["bob"], message("old"))
    now += OUTBOX_TTL_MS + 1
    expect(await outbox.list()).toEqual([])

    for (let i = 0; i <= MAX_OUTBOX; i++) {
      await outbox.send(routeOf(null), `0x${i}`, ["bob"], message(String(i)))
    }
    const rows = await outbox.list()
    expect(rows).toHaveLength(MAX_OUTBOX)
    expect(rows[0]!.ref).toBe("0x1")
    expect(JSON.parse((await storage.getItem(MESSAGE_OUTBOX_STORAGE_KEY))!)).toHaveLength(
      MAX_OUTBOX,
    )
  })
})
