import { describe, expect, it } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"
import { ParkingRequestReceiver } from "../../src/xmtp/ParkingRequestReceiver"
import type { RequestReceiverLike } from "../../src/xmtp/inboxDriver"
import type { RequestReceiveStatus } from "../../src/xmtp/requestReceiverTypes"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const signature = (n: number) =>
  ({ kind: "pot-signature", potAddress: `0xpot${n}` } as unknown as AztecPaymentRequestContent)

/** A receiver that knows only the pots in `known`. */
function receiverFor(known: Set<string>): RequestReceiverLike & { seen: number } {
  const inner = {
    seen: 0,
    async process(input: { content: AztecPaymentRequestContent }): Promise<RequestReceiveStatus> {
      inner.seen++
      const pot = (input.content as { potAddress: string }).potAddress
      return known.has(pot)
        ? { status: "accepted", kind: "pot-signature" }
        : { status: "ignored", reason: "unknown-pot" }
    },
  }
  return inner
}

describe("ParkingRequestReceiver", () => {
  it("lands a signature for a pot this device attaches later", async () => {
    const known = new Set<string>()
    const inner = receiverFor(known)
    const receiver = new ParkingRequestReceiver(inner, new InMemoryStorageAdapter())

    expect(await receiver.process({ content: signature(1), senderXmtpAddresses: ["0xa"] })).toEqual(
      { status: "ignored", reason: "unknown-pot" },
    )
    expect(await receiver.replay()).toBe(0)

    known.add("0xpot1")
    expect(await receiver.replay()).toBe(1)
    // Landed once; nothing is left to re-run.
    inner.seen = 0
    expect(await receiver.replay()).toBe(0)
    expect(inner.seen).toBe(0)
  })

  it("replays a message whose sender's tag resolves later", async () => {
    let resolved = false
    const inner: RequestReceiverLike = {
      process: async () =>
        resolved
          ? { status: "accepted", kind: "pot-join" }
          : { status: "ignored", reason: "sender-unresolved" },
    }
    const receiver = new ParkingRequestReceiver(inner, new InMemoryStorageAdapter())
    await receiver.process({ content: signature(1), senderXmtpAddresses: ["0xa"] })
    expect(await receiver.replay()).toBe(0)
    resolved = true
    expect(await receiver.replay()).toBe(1)
  })

  it("never parks a real binding mismatch", async () => {
    const storage = new InMemoryStorageAdapter()
    const inner: RequestReceiverLike = {
      process: async () => ({ status: "ignored", reason: "sender-binding-mismatch" }),
    }
    await new ParkingRequestReceiver(inner, storage).process({
      content: signature(1),
      senderXmtpAddresses: ["0xa"],
    })
    expect(await storage.getItem("@obsidion/xmtp-parked-requests")).toBeNull()
  })

  it("never parks a message that failed for good", async () => {
    const storage = new InMemoryStorageAdapter()
    const inner: RequestReceiverLike = {
      process: async () => ({ status: "ignored", reason: "invalid-pot-signature" }),
    }
    const receiver = new ParkingRequestReceiver(inner, storage)
    await receiver.process({ content: signature(1), senderXmtpAddresses: [] })
    expect(await storage.getItem("@obsidion/xmtp-parked-requests")).toBeNull()
  })

  it("drops parked messages past their time", async () => {
    let now = 1_000
    const known = new Set<string>()
    const inner = receiverFor(known)
    const receiver = new ParkingRequestReceiver(inner, new InMemoryStorageAdapter(), () => now)
    await receiver.process({ content: signature(1), senderXmtpAddresses: [] })
    now += 15 * 24 * 60 * 60 * 1000
    known.add("0xpot1")
    expect(await receiver.replay()).toBe(0)
  })

  it("keeps the sender inbox through park and replay", async () => {
    const known = new Set<string>()
    const seen: (string | undefined)[] = []
    const inner: RequestReceiverLike = {
      process: async (input) => {
        seen.push(input.senderInboxId)
        const pot = (input.content as { potAddress: string }).potAddress
        return known.has(pot)
          ? { status: "accepted", kind: "pot-signature" }
          : { status: "ignored", reason: "unknown-pot" }
      },
    }
    const receiver = new ParkingRequestReceiver(inner, new InMemoryStorageAdapter())
    await receiver.process({
      content: signature(1),
      senderXmtpAddresses: ["0xa"],
      senderInboxId: "inbox-me",
    })
    known.add("0xpot1")
    expect(await receiver.replay()).toBe(1)
    expect(seen).toEqual(["inbox-me", "inbox-me"])
  })

  it("replays a row parked before the sender inbox was kept", async () => {
    const storage = new InMemoryStorageAdapter()
    await storage.setItem(
      "@obsidion/xmtp-parked-requests",
      JSON.stringify([
        { content: signature(1), senderXmtpAddresses: ["0xa"], parkedAt: Date.now() },
      ]),
    )
    const seen: { senderInboxId?: string }[] = []
    const inner: RequestReceiverLike = {
      process: async (input) => (seen.push(input), { status: "accepted", kind: "pot-signature" }),
    }
    expect(await new ParkingRequestReceiver(inner, storage).replay()).toBe(1)
    expect(seen[0]).not.toHaveProperty("senderInboxId")
    expect(JSON.parse((await storage.getItem("@obsidion/xmtp-parked-requests"))!)).toEqual([])
  })

  it("does not let a peer's copy of the same content evict this wallet's own parked copy", async () => {
    const storage = new InMemoryStorageAdapter()
    const known = new Set<string>()
    const inner = receiverFor(known)
    const receiver = new ParkingRequestReceiver(inner, storage)
    await receiver.process({
      content: signature(1),
      senderXmtpAddresses: ["0xb"],
      senderInboxId: "inbox-me",
    })
    await receiver.process({
      content: signature(1),
      senderXmtpAddresses: ["0xb"],
      senderInboxId: "inbox-bob",
    })
    const parked = JSON.parse((await storage.getItem("@obsidion/xmtp-parked-requests"))!)
    expect(parked.map((r: { senderInboxId: string }) => r.senderInboxId)).toEqual([
      "inbox-me",
      "inbox-bob",
    ])
    known.add("0xpot1")
    expect(await receiver.replay()).toBe(2)
  })
})
