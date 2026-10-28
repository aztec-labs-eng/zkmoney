// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Buffer as PolyfillBuffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  buildGroupMessage,
  buildGroupNudge,
  buildGroupReaction,
  derivePotSigningPubkey,
  encodePotPubkey,
} from "@obsidion/sdk"
import {
  GroupLedgerIngest,
  GroupLedgerStore,
  RequestReceiver,
  signMessage,
  signNudge,
  signReaction,
  type GroupEntryVerifier,
  type GroupLedgerRoster,
  type RequestStoreWrites,
} from "../../src/index.js"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

// See ledgerSigning.test.ts: line the Buffer classes up so the hashing under test is what ships.
const nodeBuffer = globalThis.Buffer
beforeAll(() => {
  globalThis.Buffer = PolyfillBuffer as unknown as typeof globalThis.Buffer
})
afterAll(() => {
  globalThis.Buffer = nodeBuffer
})

const GROUP = "g1"
const PEER = "0xpeer"
const SIG = "0x" + "ab".repeat(64)

const roster: GroupLedgerRoster = {
  memberTags: ["alice", "bob", "carol"],
  signerPubkeys: ["0xpk-alice", "0xpk-bob", "0xpk-carol"],
}

const messageWire = (overrides: Record<string, unknown> = {}) => ({
  kind: "group-message",
  requestId: "grp-msg-g1-m1",
  groupId: GROUP,
  messageId: "m1",
  text: "Booked the cabin",
  sentBy: "alice",
  sentAt: 1_700_000_000_000,
  senderTag: "alice",
  signature: SIG,
  ...overrides,
})

const reactionWire = (overrides: Record<string, unknown> = {}) => ({
  kind: "group-reaction",
  requestId: "grp-rx",
  groupId: GROUP,
  targetId: "m1",
  symbol: "heart",
  action: "add",
  reactedBy: "bob",
  reactedAt: 1_700_000_001_000,
  senderTag: "bob",
  signature: SIG,
  ...overrides,
})

const nudgeWire = (overrides: Record<string, unknown> = {}) => ({
  kind: "group-nudge",
  requestId: "grp-nudge-g1-n1",
  groupId: GROUP,
  nudgeId: "n1",
  fromTag: "alice",
  toTag: "bob",
  amountAtomic: "2000",
  nudgedAt: 1_700_000_002_000,
  senderTag: "alice",
  signature: SIG,
  ...overrides,
})

function harness(options: { valid?: boolean; verifier?: GroupEntryVerifier } = {}) {
  const store = new GroupLedgerStore(new InMemoryStorageAdapter())
  const checked: string[] = []
  const stub = async (_entry: unknown, pubkey: string) => (
    checked.push(pubkey), options.valid ?? true
  )
  const verifier: GroupEntryVerifier = options.verifier ?? {
    verifyExpense: stub,
    verifyVoid: stub,
    verifyRound: stub,
    verifySettledEdge: stub,
    verifyMessage: stub,
    verifyReaction: stub,
    verifyNudge: stub,
    verifyPot: stub,
  }
  const ingest = new GroupLedgerIngest(
    store,
    { resolveGroupRoster: async (id) => (id === GROUP ? roster : null) },
    { resolveTagIdentity: async () => ({ xmtpAddress: PEER }) },
    undefined,
    verifier,
  )
  return { store, ingest, checked }
}

describe("GroupLedgerIngest — messages", () => {
  it("stores a message checked against the author's roster key", async () => {
    const h = harness()
    expect(await h.ingest.ingest(messageWire(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-message",
    })
    expect(h.checked).toEqual(["0xpk-alice"])
    const { messages } = await h.store.listChat(GROUP)
    expect(messages).toEqual([
      {
        groupId: GROUP,
        id: "m1",
        text: "Booked the cabin",
        sentBy: "alice",
        sentAt: 1_700_000_000_000,
        signature: SIG,
      },
    ])
  })

  it("drops a bad signature, an outsider, and an unknown group before persisting", async () => {
    const bad = harness({ valid: false })
    expect(await bad.ingest.ingest(messageWire(), [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
    expect((await bad.store.listChat(GROUP)).messages).toHaveLength(0)

    const h = harness()
    expect(
      await h.ingest.ingest(messageWire({ sentBy: "mallory", senderTag: "mallory" }), [PEER]),
    ).toEqual({ status: "ignored", reason: "not-a-group-member" })
    // Relayed by a member but signed as an outsider.
    expect(await h.ingest.ingest(messageWire({ sentBy: "mallory" }), [PEER])).toEqual({
      status: "ignored",
      reason: "not-a-group-member",
    })
    expect(await h.ingest.ingest(messageWire({ groupId: "g2" }), [PEER])).toEqual({
      status: "ignored",
      reason: "unknown-group",
    })
    expect(await h.ingest.ingest(messageWire(), ["0xsomeoneelse"])).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect((await h.store.listChat(GROUP)).messages).toHaveLength(0)
  })

  it("drops text over the byte cap", async () => {
    const h = harness()
    expect(await h.ingest.ingest(messageWire({ text: "x".repeat(281) }), [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
  })

  it("dedupes a re-delivery", async () => {
    const h = harness()
    await h.ingest.ingest(messageWire(), [PEER])
    expect(await h.ingest.ingest(messageWire(), [PEER])).toEqual({ status: "duplicate" })
    expect((await h.store.listChat(GROUP)).messages).toHaveLength(1)
  })
})

describe("GroupLedgerIngest — reactions", () => {
  it("keeps the newest add or remove per member and symbol", async () => {
    const h = harness()
    expect(await h.ingest.ingest(reactionWire(), [PEER])).toMatchObject({ status: "accepted" })
    expect(await h.ingest.ingest(reactionWire(), [PEER])).toEqual({ status: "duplicate" })
    const removed = reactionWire({ action: "remove", reactedAt: 1_700_000_005_000 })
    expect(await h.ingest.ingest(removed, [PEER])).toMatchObject({ status: "accepted" })
    // An older add arriving late does not resurrect it.
    expect(await h.ingest.ingest(reactionWire({ reactedAt: 1_700_000_003_000 }), [PEER])).toEqual({
      status: "duplicate",
    })
    const { reactions } = await h.store.listChat(GROUP)
    expect(reactions).toHaveLength(1)
    expect(reactions[0]).toMatchObject({ action: "remove", reactedAt: 1_700_000_005_000 })
  })

  it("checks the reactor's key and refuses one outside the roster", async () => {
    const h = harness()
    await h.ingest.ingest(reactionWire(), [PEER])
    expect(h.checked).toEqual(["0xpk-bob"])
    expect(
      await h.ingest.ingest(reactionWire({ reactedBy: "mallory", senderTag: "mallory" }), [PEER]),
    ).toEqual({ status: "ignored", reason: "not-a-group-member" })
    expect(await h.ingest.ingest(reactionWire({ symbol: "skull" }), [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
  })
})

describe("GroupLedgerIngest — nudges", () => {
  it("stores a nudge between two members, signed by the nudger", async () => {
    const h = harness()
    expect(await h.ingest.ingest(nudgeWire(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-nudge",
    })
    expect(h.checked).toEqual(["0xpk-alice"])
    expect(await h.ingest.ingest(nudgeWire(), [PEER])).toEqual({ status: "duplicate" })
    const { nudges } = await h.store.listChat(GROUP)
    expect(nudges).toEqual([
      expect.objectContaining({ id: "n1", fromTag: "alice", toTag: "bob", amount: 2000n }),
    ])
  })

  it("refuses a nudge at an outsider or at oneself", async () => {
    const h = harness()
    expect(await h.ingest.ingest(nudgeWire({ toTag: "mallory" }), [PEER])).toEqual({
      status: "ignored",
      reason: "not-a-group-member",
    })
    expect(await h.ingest.ingest(nudgeWire({ toTag: "Alice" }), [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
    expect(await h.ingest.ingest(nudgeWire({ amountAtomic: "0" }), [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
  })
})

describe("GroupLedgerIngest — real signatures", () => {
  const ALICE = new Fr(111n)
  const MALLORY = new Fr(222n)

  async function realHarness() {
    const store = new GroupLedgerStore(new InMemoryStorageAdapter())
    const pubkey = encodePotPubkey(await derivePotSigningPubkey(ALICE))
    const ingest = new GroupLedgerIngest(
      store,
      {
        resolveGroupRoster: async () => ({
          memberTags: ["alice", "bob"],
          signerPubkeys: [pubkey, encodePotPubkey(await derivePotSigningPubkey(new Fr(333n)))],
        }),
      },
      { resolveTagIdentity: async () => ({ xmtpAddress: PEER }) },
    )
    return { store, ingest }
  }

  it("accepts what the roster key signed and rejects a forged signer", async () => {
    const h = await realHarness()
    const draft = { groupId: GROUP, id: "m1", text: "hi", sentBy: "alice", sentAt: 1 }
    const good = buildGroupMessage({
      groupId: GROUP,
      messageId: "m1",
      text: "hi",
      sentBy: "alice",
      sentAt: 1,
      signature: await signMessage(ALICE, draft),
    })
    expect(await h.ingest.ingest(good, [PEER])).toMatchObject({ status: "accepted" })

    const forged = buildGroupMessage({
      groupId: GROUP,
      messageId: "m2",
      text: "pay me",
      sentBy: "alice",
      sentAt: 2,
      signature: await signMessage(MALLORY, { ...draft, id: "m2", text: "pay me", sentAt: 2 }),
    })
    expect(await h.ingest.ingest(forged, [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })

    const reaction = {
      groupId: GROUP,
      targetId: "m1",
      symbol: "fire" as const,
      action: "add" as const,
      reactedBy: "alice",
      reactedAt: 3,
    }
    const signedReaction = buildGroupReaction({
      ...reaction,
      signature: await signReaction(ALICE, reaction),
    })
    expect(await h.ingest.ingest(signedReaction, [PEER])).toMatchObject({ status: "accepted" })

    const nudge = { groupId: GROUP, id: "n1", fromTag: "alice", toTag: "bob", nudgedAt: 4 }
    const signedNudge = buildGroupNudge({
      groupId: GROUP,
      nudgeId: "n1",
      fromTag: "alice",
      toTag: "bob",
      nudgedAt: 4,
      signature: await signNudge(ALICE, nudge),
    })
    expect(await h.ingest.ingest(signedNudge, [PEER])).toMatchObject({ status: "accepted" })
    // The amount is signed: adding one after the fact breaks it.
    expect(
      await h.ingest.ingest({ ...signedNudge, nudgeId: "n1", amountAtomic: "5" }, [PEER]),
    ).toEqual({ status: "ignored", reason: "invalid-group-entry" })

    const chat = await h.store.listChat(GROUP)
    expect([chat.messages.length, chat.reactions.length, chat.nudges.length]).toEqual([1, 1, 1])
  })
})

describe("GroupLedgerIngest — this wallet's own chat from its other device, real signatures", () => {
  const ALICE = new Fr(111n)
  const MALLORY = new Fr(222n)
  const BOB_PEER = "0xpeerbob"
  const own = { tag: "alice", l2Address: "0xalice" }

  it("lands what its own pot key signed with no registry read, and still refuses a forged signer", async () => {
    const store = new GroupLedgerStore(new InMemoryStorageAdapter())
    const lookups: string[] = []
    const ingest = new GroupLedgerIngest(
      store,
      {
        resolveGroupRoster: async () => ({
          memberTags: ["alice", "bob"],
          signerPubkeys: [
            encodePotPubkey(await derivePotSigningPubkey(ALICE)),
            encodePotPubkey(await derivePotSigningPubkey(new Fr(333n))),
          ],
        }),
      },
      { resolveTagIdentity: async (tag) => (lookups.push(tag), { xmtpAddress: "0xpeeralice" }) },
    )
    const draft = { groupId: GROUP, id: "m1", text: "hi", sentBy: "alice", sentAt: 1 }
    const good = buildGroupMessage({
      groupId: GROUP,
      messageId: "m1",
      text: "hi",
      sentBy: "alice",
      sentAt: 1,
      signature: await signMessage(ALICE, draft),
    })
    expect(await ingest.ingest(good, [BOB_PEER], own)).toEqual({
      status: "accepted",
      kind: "group-message",
    })
    expect(await ingest.ingest(good, [BOB_PEER], own)).toEqual({ status: "duplicate" })

    const forged = buildGroupMessage({
      groupId: GROUP,
      messageId: "m2",
      text: "pay me",
      sentBy: "alice",
      sentAt: 2,
      signature: await signMessage(MALLORY, { ...draft, id: "m2", text: "pay me", sentAt: 2 }),
    })
    expect(await ingest.ingest(forged, [BOB_PEER], own)).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
    // Without the own inbox the same signed message is the peer's to vouch for, and bob is not alice.
    expect(await ingest.ingest({ ...good, messageId: "m3" }, [BOB_PEER])).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect(lookups).toEqual(["alice"])
    expect((await store.listChat(GROUP)).messages.map((m) => m.id)).toEqual(["m1"])
  })
})

describe("RequestReceiver routing", () => {
  it("hands the chat kinds to the group ingest, not the request store", async () => {
    const h = harness()
    const store: RequestStoreWrites = {
      addIncomingRequest: async () => {
        throw new Error("chat must not reach the request store")
      },
      applyStatus: async () => {
        throw new Error("chat must not reach the request store")
      },
    }
    const receiver = new RequestReceiver(
      store,
      undefined,
      undefined,
      undefined,
      undefined,
      h.ingest,
    )
    for (const content of [messageWire(), reactionWire(), nudgeWire()]) {
      const result = await receiver.process({
        content: content as never,
        senderXmtpAddresses: [PEER],
      })
      expect(result.status).toBe("accepted")
    }
  })
})
