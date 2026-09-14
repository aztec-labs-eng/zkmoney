/**
 * A pot invite, exactly as the creator's wallet announces it, lands on the invitee through the real
 * receive adapters and reaches every surface that shows it: the creator's chat, the Pots page's
 * pending rows, and the notification bell.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { buildPaymentRequest } from "@obsidion/sdk"
import {
  AppNotificationStore,
  PotInviteNotificationProducer,
  RequestReceiver,
  RequestStorage,
  potInviteRequestId,
  type Contact,
  type IStorageAdapter,
} from "@obsidion/front-core"
import { createRequestBindingResolver, createRequestStoreWrites } from "../src/platform/xmtp/adapters"
import { buildContactChat } from "../src/features/contacts/contactChat"
import { pendingPotRows } from "../src/features/paylink/pendingPots"

const CREATOR_XMTP = "0x" + "aa".repeat(20)

function memStorage(): IStorageAdapter {
  const m = new Map<string, string>()
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => {
      m.set(k, v)
    },
    removeItem: async (k) => {
      m.delete(k)
    },
    clear: async () => {
      m.clear()
    },
  }
}

const creatorContact: Contact = {
  id: "c-alice",
  name: "Alice",
  tag: "alice",
  address: "0x" + "11".repeat(32),
  addressKind: "aztec-l2",
} as unknown as Contact

describe("pot invite receive path", () => {
  beforeEach(() => {
    RequestStorage.resetForTests()
    PotInviteNotificationProducer.resetForTests()
  })

  it("an announced invite reaches the chat, the Pots page and the bell", async () => {
    const storage = memStorage()
    const store = RequestStorage.get(storage)
    const receiver = new RequestReceiver(
      createRequestStoreWrites(store),
      undefined,
      createRequestBindingResolver(async () => ({ xmtpAddress: CREATOR_XMTP })),
    )

    // What `sendPotInvites` puts on the wire: the row id, not a field.
    const content = buildPaymentRequest({
      requestId: potInviteRequestId("1700000000-ab12cd", "bob"),
      requesterTag: "alice",
      amountAtomic: "0",
      token: { address: "0x" + "33".repeat(32), symbol: "zkUSD", decimals: 6 },
      networkId: "aztec-testnet",
      note: "Pot invite: Ski trip (3 members)",
      invite: "split-pot",
      potMode: "multisig",
      potKind: "pot",
      potName: "Ski trip",
    })
    expect(await receiver.process({ content, senderXmtpAddresses: [CREATOR_XMTP] })).toEqual({
      status: "accepted",
      kind: "request",
    })

    const rows = await store.list()
    expect(rows).toHaveLength(1)

    // Chat with the creator: an incoming invite bubble.
    const chat = buildContactChat(creatorContact, { requests: rows })
    expect(chat).toHaveLength(1)
    expect(chat[0]).toMatchObject({ role: "request-in", invite: "split-pot", potName: "Ski trip" })

    // Pots page: the pending pot with this member's state.
    expect(pendingPotRows(rows)).toMatchObject([
      { draftId: "1700000000-ab12cd", creatorTag: "alice", state: "invited", name: "Ski trip" },
    ])

    // Bell: the producer mints the invite.
    const notifications = new AppNotificationStore(memStorage())
    await notifications.load()
    const producer = PotInviteNotificationProducer.getOrCreate({
      notificationStore: notifications,
      requests: store,
      myTag: () => "bob",
    })
    producer.start()
    await producer.flush()
    const titles = notifications.list().map((n) => n.title)
    expect(titles.some((t) => /invite/i.test(t))).toBe(true)
    producer.stop()
  })
})
