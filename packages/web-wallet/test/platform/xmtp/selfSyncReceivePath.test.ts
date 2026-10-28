/**
 * Alice's second device, fed the copies XMTP delivers of what her first device sent bob, through
 * the real receive adapters: her group, its ledger and her pot signatures land there too, and a
 * copy bob forwards under her name does not.
 */
import { describe, expect, it, vi } from "vitest"
import {
  buildGroupExpense,
  buildPaymentRequestAccepted,
  buildPotSignature,
  computePotProposalHash,
  potProposalFromWire,
  type AztecPaymentRequestContent,
  type PotProposalWire,
} from "@obsidion/sdk"
import {
  createRequests,
  memoryBackend,
  memoryStore,
  openDatabase,
  GroupLedgerIngest,
  GroupLedgerStore,
  ParkingRequestReceiver,
  PotSignatureIngest,
  PotSignatureStore,
  RequestBroadcaster,
  RequestReceiver,
  potInviteRequestId,
  type GroupEntryVerifier,
  type IStorageAdapter,
  type IXmtpSender,
} from "@obsidion/front-core"
import {
  createOwnInboxResolver,
  createRequestBindingResolver,
  createRequestStoreWrites,
} from "../../../src/platform/xmtp/adapters"
import { sendGroupInvites } from "../../../src/features/group/groupInvites"
import { loadGroup, type GroupRecord } from "../../../src/features/group/groupStore"
import { applyGroupJoins, createGroupRosterResolver } from "../../../src/features/group/groupSync"
import { listLinkRecords, type DraftStorage } from "../../../src/features/paylink/linkRecords"
import { sharePotWithMembers } from "../../../src/features/paylink/splitShare"

const ALICE_L2 = "0x" + "0a".repeat(32)
const BOB_L2 = "0x" + "0b".repeat(32)
const ALICE_XMTP = "0x" + "aa".repeat(20)
const BOB_XMTP = "0x" + "bb".repeat(20)
const ALICE_PK = "0x" + "a1".repeat(64)
const BOB_PK = "0x" + "b1".repeat(64)
const ALICE_INBOX = "inbox-alice"
const BOB_INBOX = "inbox-bob"
const GROUP_ID = "1700000000-ab12cd"
const POT = "0x" + "77".repeat(32)
const TOKEN = { address: "0x" + "33".repeat(32), symbol: "zkUSD", decimals: 6 }

vi.mock("../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ address: ALICE_L2, handle: "alice", claimedAt: 1 }),
}))
vi.mock("../../../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: () => ({
    name: "Flights",
    members: [ALICE_L2, BOB_L2].map((a) => ({ toString: () => a })),
  }),
}))
vi.mock("../../../src/features/paylink/potRoster", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  paylinkEscrowAddress: async () => ({ toString: () => POT }),
}))

function memStorage(): IStorageAdapter {
  const m = new Map<string, string>()
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
    clear: async () => m.clear(),
  }
}

function local(): DraftStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

/** A signature here is the signer's pubkey: the checks below only care whose key it is. */
const signedBy = (pubkey: string) => pubkey
const keyCheck = async (entry: { signature?: string }, pubkey: string) =>
  entry.signature?.toLowerCase() === pubkey.toLowerCase()
const verifier: GroupEntryVerifier = {
  verifyExpense: keyCheck,
  verifyVoid: keyCheck,
  verifyRound: keyCheck,
  verifySettledEdge: keyCheck,
  verifyMessage: keyCheck,
  verifyReaction: keyCheck,
  verifyNudge: keyCheck,
  verifyPot: keyCheck,
}

const identities: Record<string, { xmtpAddress: string; l2Address: string }> = {
  alice: { xmtpAddress: ALICE_XMTP, l2Address: ALICE_L2 },
  bob: { xmtpAddress: BOB_XMTP, l2Address: BOB_L2 },
}

/** Captures what alice's first device puts on the wire. */
function wire() {
  const sent: AztecPaymentRequestContent[] = []
  const sender: IXmtpSender = {
    canMessage: async (addresses) =>
      Object.fromEntries(addresses.map((a) => [a.toLowerCase(), true])),
    sendRequest: async (_peer, content) => (sent.push(content), "msg"),
  }
  return { sent, broadcaster: new RequestBroadcaster(sender) }
}

/** Alice's second device: its own storage, the real receiver over the web adapters. */
function secondDevice() {
  const storage = memStorage()
  const groupIndex = local()
  const requests = createRequests({
    db: openDatabase(memoryBackend()),
    payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
  })
  const ledger = new GroupLedgerStore(storage)
  const signatures = new PotSignatureStore(storage)
  let parking: ParkingRequestReceiver | null = null
  const binding = { resolveTagIdentity: async (tag: string) => identities[tag] ?? null }
  const receiver = new RequestReceiver(
    createRequestStoreWrites(requests, groupIndex, () => parking!.replay()),
    undefined,
    createRequestBindingResolver(async (tag) => identities[tag] ?? null),
    { admitsRequester: async (tag) => tag === "bob" },
    new PotSignatureIngest(
      signatures,
      {
        resolvePotRoster: async (address) =>
          address === POT && listLinkRecords(groupIndex).length > 0
            ? { memberAddresses: [ALICE_L2, BOB_L2], signerPubkeys: [ALICE_PK, BOB_PK] }
            : null,
      },
      {
        verify: async ({ proposal, pubkey, signature }) => ({
          valid: signature.toLowerCase() === pubkey.toLowerCase(),
          proposalHash: computePotProposalHash(potProposalFromWire(proposal)),
        }),
      },
      binding,
    ),
    new GroupLedgerIngest(
      ledger,
      createGroupRosterResolver(groupIndex),
      binding,
      undefined,
      verifier,
    ),
    undefined,
    undefined,
    createOwnInboxResolver({ inboxId: ALICE_INBOX }),
  )
  parking = new ParkingRequestReceiver(receiver, memStorage())
  const fromAlice = (content: AztecPaymentRequestContent) =>
    parking!.process({ content, senderXmtpAddresses: [BOB_XMTP], senderInboxId: ALICE_INBOX })
  const fromBob = (content: AztecPaymentRequestContent) =>
    parking!.process({ content, senderXmtpAddresses: [BOB_XMTP], senderInboxId: BOB_INBOX })
  return { groupIndex, requests, ledger, signatures, parking, fromAlice, fromBob }
}

const group: GroupRecord = {
  groupId: GROUP_ID,
  name: "Ski trip",
  members: [{ tag: "alice", signerPubkey: ALICE_PK }, { tag: "bob" }],
  role: "created",
  createdAt: 1,
}

const expense = (over: { expenseId?: string; recordedBy?: string; signature?: string } = {}) =>
  buildGroupExpense({
    groupId: GROUP_ID,
    expenseId: over.expenseId ?? "e1",
    payerTag: "alice",
    description: "Cabin",
    amountAtomic: 6000n,
    between: ["alice", "bob"],
    splitKind: "equal",
    recordedAt: 1_700_000_000_000,
    recordedBy: over.recordedBy ?? "alice",
    signature: over.signature ?? signedBy(ALICE_PK),
  })

const proposal: PotProposalWire = {
  action: "close",
  salt: "0x" + "13".repeat(32),
  validUntil: 1_790_000_000,
  legs: [],
  shares: ["100", "400"],
  debits: ["0", "0"],
}

describe("a wallet's own messages on its second device", () => {
  it("rebuilds the group, lands its parked ledger, seats a joiner and refuses a forwarded copy", async () => {
    const device = secondDevice()
    const { sent, broadcaster } = wire()

    // Her expense in the DM with bob arrives before her invite to him: it waits for the group.
    expect(await device.fromAlice(expense())).toEqual({
      status: "ignored",
      reason: "unknown-group",
    })

    await sendGroupInvites(group, {
      broadcaster,
      resolveXmtpAddress: async () => BOB_XMTP,
      sendOrQueue: vi.fn(),
      requesterTag: "alice",
      networkId: "aztec-testnet",
      token: TOKEN,
      store: { addIfAbsent: async () => ({ inserted: true }) },
      origin: "https://w",
    })
    expect(sent).toHaveLength(1)
    expect(await device.fromAlice(sent[0]!)).toEqual({ status: "accepted", kind: "request" })
    expect(loadGroup(device.groupIndex, GROUP_ID)).toMatchObject({
      role: "created",
      members: [{ tag: "alice", signerPubkey: ALICE_PK }, { tag: "bob" }],
    })
    const inviteId = potInviteRequestId(GROUP_ID, "bob")
    expect(await device.requests.get(inviteId)).toMatchObject({
      direction: "outgoing",
      status: "pending",
      contactTag: "bob",
    })
    await vi.waitFor(async () => expect(await device.ledger.listExpenses(GROUP_ID)).toHaveLength(1))

    // Bob joins from his own inbox: the mirrored row flips and the roster seats him.
    const accept = buildPaymentRequestAccepted({
      requestId: inviteId,
      networkId: "aztec-testnet",
      signingPubkey: BOB_PK,
      joinerL2Address: BOB_L2,
      potKind: "group",
    })
    expect(await device.fromBob(accept)).toEqual({ status: "accepted", kind: "request-accepted" })
    applyGroupJoins(device.groupIndex, [...(await device.requests.all())])
    expect(loadGroup(device.groupIndex, GROUP_ID)?.members[1]).toMatchObject({
      tag: "bob",
      signerPubkey: BOB_PK,
      address: BOB_L2,
    })

    // The same copy again, as a history replay would bring it, adds nothing.
    expect(await device.fromAlice(expense())).toEqual({ status: "duplicate" })
    expect(await device.fromAlice(sent[0]!)).toEqual({ status: "duplicate" })

    // Bob forwarding her signed entry from his inbox is not her own message.
    expect(await device.fromBob(expense({ expenseId: "e2" }))).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    // An entry under her name that her key did not sign fails even from her own inbox.
    expect(await device.fromAlice(expense({ expenseId: "e3", signature: BOB_PK }))).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
    expect((await device.ledger.listExpenses(GROUP_ID)).map((e) => e.id)).toEqual(["e1"])
  })

  it("attaches a pot she shared and lands her parked signature as her own", async () => {
    const device = secondDevice()
    const { sent, broadcaster } = wire()

    const signature = buildPotSignature({
      potAddress: POT,
      networkId: "aztec-testnet",
      proposalHash: computePotProposalHash(potProposalFromWire(proposal)),
      proposal,
      memberIndex: 0,
      senderTag: "alice",
      signature: signedBy(ALICE_PK),
    })
    expect(await device.fromAlice(signature)).toEqual({ status: "ignored", reason: "unknown-pot" })

    await sharePotWithMembers(
      "1700000000-ff00ee",
      [{ tag: "bob", name: "Bob", address: BOB_L2 }],
      "https://w/pots/pot#lead-pot",
      2,
      {
        broadcaster,
        resolveXmtpAddress: async () => BOB_XMTP,
        sendOrQueue: vi.fn(),
        requesterTag: "alice",
        networkId: "aztec-testnet",
        token: TOKEN,
      },
      "Flights",
    )
    expect(await device.fromAlice(sent[0]!)).toEqual({ status: "accepted", kind: "request" })
    expect(listLinkRecords(device.groupIndex)).toMatchObject([
      { fragment: "lead-pot", flavor: "split", role: "created", name: "Flights" },
    ])

    await vi.waitFor(async () => expect(await device.signatures.list(POT)).toHaveLength(1))
    const [row] = await device.signatures.list(POT)
    expect(row).toMatchObject({ memberIndex: 0, pubkey: ALICE_PK, mine: true })
    expect(await device.fromAlice(signature)).toEqual({ status: "duplicate" })
    expect(await device.fromAlice(sent[0]!)).toEqual({ status: "duplicate" })
  })
})
