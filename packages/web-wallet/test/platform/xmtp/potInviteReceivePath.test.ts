/**
 * A pot invite, exactly as the creator's wallet announces it, lands on the invitee through the real
 * receive adapters and reaches every surface that shows it: the creator's chat, the Pots page's
 * pending rows, and the notification bell.
 */
import { describe, expect, it } from "vitest"
import { buildPaymentRequest } from "@obsidion/sdk"
import {
  RequestReceiver,
  createRequests,
  memoryBackend,
  memoryStore,
  openDatabase,
  potEntries,
  potInviteRequestId,
  selectContactChat,
  type Feed,
} from "@obsidion/front-core"
import { createRequestBindingResolver, createRequestStoreWrites } from "../../../src/platform/xmtp/adapters"
import { chatMessageOf } from "../../../src/features/contacts/contactChat"
import { pendingPotRows } from "../../../src/features/paylink/pendingPots"

const CREATOR_XMTP = "0x" + "aa".repeat(20)

const creatorContact = {
  tag: "alice",
  address: "0x" + "11".repeat(32),
  addressKind: "aztec-l2" as const,
}

describe("pot invite receive path", () => {
  it("an announced invite reaches the chat, the Pots page and the bell", async () => {
    const payments = memoryStore({ rows: [], deposits: [], loaded: true, failed: false })
    const store = createRequests({ db: openDatabase(memoryBackend()), payments: payments.readonly })
    await store.ready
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

    const rows = [...(await store.all())]
    expect(rows).toHaveLength(1)

    // Chat with the creator: an incoming invite bubble.
    const feed = { items: [] } as unknown as Feed
    const chat = selectContactChat(feed, rows, creatorContact, Date.now()).map(chatMessageOf)
    expect(chat).toHaveLength(1)
    expect(chat[0]).toMatchObject({ role: "request-in", invite: "split-pot", potName: "Ski trip" })

    // Pots page: the pending pot with this member's state.
    expect(pendingPotRows(rows)).toMatchObject([
      { draftId: "1700000000-ab12cd", creatorTag: "alice", state: "invited", name: "Ski trip" },
    ])

    // Bell: the invite is listed.
    const entries = potEntries(
      { me: "bob", requests: rows, signatures: [], groups: [], loaded: true },
      Date.now(),
    )
    expect(entries.some((entry) => entry.about.kind === "potInvite")).toBe(true)
  })
})
