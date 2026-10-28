/**
 * Self-sync on the XMTP dev network through the wallet's own send and receive code: one inbox with
 * two installations (one user, two devices) and a peer. What installation 1 sends the peer lands on
 * installation 2 as its own (the group it created, its cost, the pot it shared, its pot signature),
 * reads as a duplicate on installation 1, and is refused when the peer's inbox sends it.
 *
 * Needs only egress to grpc.dev.xmtp.network:443. Synthetic identities; the Registry, the master
 * secret and the node's chain id are stubbed.
 *   pnpm test:xmtp-self-sync
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Buffer as PolyfillBuffer } from "buffer"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { generatePrivateKey } from "viem/accounts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  buildGroupExpense,
  buildPaymentRequest,
  buildPotSignature,
  derivePotSigningPubkey,
  encodePaylinkInline,
  encodePotPubkey,
  newPotProposal,
  potProposalToWire,
  signPotProposal,
  type AztecPaymentRequestContent,
  type ObsidionWallet,
  type PaylinkParams,
} from "@obsidion/sdk"
import {
  createRequests,
  memoryBackend,
  memoryStore,
  openDatabase,
  type Requests,
  ContactStorage,
  GroupLedgerStore,
  ParkingRequestReceiver,
  PotSignatureStore,
  RequestBroadcaster,
  RequestReceiver,
  XmtpInboxReceiverDriver,
  setActiveNetworkId,
  signExpense,
  type IStorageAdapter,
  type IXmtpSender,
  type RequestReceiveStatus,
  type RequestReceiverLike,
} from "@obsidion/front-core"

function memoryRequests(): Requests {
  return createRequests({
    db: openDatabase(memoryBackend()),
    payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
  })
}
import {
  createInstallation,
  dmWith,
  eoaSigner,
  nodeInbox,
  sendRequest,
  type NodeClient,
} from "../../../../front-core/test/e2e/support/nodeInbox"
import { ownPotSigningPubkey } from "../../../src/features/contacts/ownPotKey"
import { resolveXmtpAddress } from "../../../src/features/contacts/requestActions"
import { addExpense } from "../../../src/features/group/groupActions"
import { sendOrQueue } from "../../../src/features/group/messageOutbox"
import { sendGroupInvites, type GroupXmtpDeps } from "../../../src/features/group/groupInvites"
import { groupManifestUrl } from "../../../src/features/group/groupManifest"
import { listGroups, loadGroup, rememberGroup } from "../../../src/features/group/groupStore"
import { saveWalletIdentity } from "../../../src/features/identity/walletIdentity"
import {
  listLinkRecords,
  rememberLink,
  type DraftStorage,
} from "../../../src/features/paylink/linkRecords"
import {
  newPotDraftId,
  potInviteRequestId,
  potLinkRequestId,
} from "../../../src/features/paylink/potDraft"
import { paylinkEscrowAddress } from "../../../src/features/paylink/potRoster"
import { signPotProposals } from "../../../src/features/paylink/splitLink"
import { sharePotWithMembers } from "../../../src/features/paylink/splitShare"
import {
  createGroupLedgerIngest,
  createOwnInboxResolver,
  createPotSignatureIngest,
  createRequestBindingResolver,
  createRequestSenderPolicy,
  createRequestStoreWrites,
} from "../../../src/platform/xmtp/adapters"
import { setXmtpSender, type LiveXmtpSender } from "../../../src/platform/xmtp/xmtpLifecycle"

/** Stubbed: the Registry and the unlocked master secret. */
const h = vi.hoisted(() => ({
  registry: new Map<string, { l2Address: string; xmtpAddress: string }>(),
  masterSecret: undefined as unknown,
}))
vi.mock("../../../src/features/contacts/registryResolution", async (original) => ({
  ...(await original<object>()),
  verifyTag: async (tag: string) => h.registry.get(tag.toLowerCase()) ?? null,
}))
vi.mock("../../../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => h.masterSecret }),
}))

const TAG_A = "selfsync-a"
const TAG_B = "selfsync-b"
const ORIGIN = "https://wallet.test"
const NETWORK_ID = "0x" + "5e".repeat(20)
const CHAIN_ID = 11155111
const ROLLUP_VERSION = 4127419662
const TOKEN = { address: "0x" + "33".repeat(32), symbol: "DAI", decimals: 18 }
/** The node's chain id and rollup version: what a pot signature is bound to. */
const wallet = {
  node: { getNodeInfo: async () => ({ l1ChainId: CHAIN_ID, rollupVersion: ROLLUP_VERSION }) },
} as unknown as ObsidionWallet

const quiet = { log: () => undefined, warn: () => undefined }

let A_L2: string

function memStorage(): IStorageAdapter {
  const m = new Map<string, string>()
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
    clear: async () => m.clear(),
  }
}

function localIndex(): DraftStorage {
  const m = new Map<string, string>()
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  }
}

async function waitFor<T>(probe: () => Promise<T | undefined | null | false>, label: string) {
  const deadline = Date.now() + 120_000
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((r) => setTimeout(r, 2_000))
  }
}

/** An installation's sends as the wallet's sender port; records each message id. */
function nodeSender(client: NodeClient, ids: string[]): LiveXmtpSender {
  const sender: IXmtpSender = {
    canMessage: async (addresses) => {
      const reach = await client.canMessage(
        addresses.map((a) => ({ identifier: a.toLowerCase(), identifierKind: 0 as never })),
      )
      return Object.fromEntries(
        addresses.map((a) => [a.toLowerCase(), !!reach.get(a.toLowerCase())]),
      )
    },
    sendRequest: async (peer, content) => {
      const id = await sendRequest(client, peer, content)
      ids.push(id)
      return id
    },
  }
  return sender as LiveXmtpSender
}

interface Received {
  kind: string
  senderInboxId?: string
  result: RequestReceiveStatus
}

/** One device: its own storage and the receive wiring `XmtpMount` builds, over one installation. */
function device(
  client: NodeClient,
  opts: {
    own: boolean
    ledger?: GroupLedgerStore
    signatures?: PotSignatureStore
    requests?: Requests
    index?: DraftStorage
  },
) {
  const storage = memStorage()
  const index = opts.index ?? localIndex()
  const requests = opts.requests ?? memoryRequests()
  const ledger = opts.ledger ?? new GroupLedgerStore(memStorage())
  const signatures = opts.signatures ?? new PotSignatureStore(memStorage())
  let parking: ParkingRequestReceiver | null = null
  const receiver = new RequestReceiver(
    createRequestStoreWrites(requests, index, () => parking!.replay()),
    quiet,
    createRequestBindingResolver(),
    // Worst case: anyone may send this wallet requests, so only the binding stands in the way.
    createRequestSenderPolicy({ getEntries: async () => [] }, () => true),
    createPotSignatureIngest(signatures, index, () => wallet, quiet),
    createGroupLedgerIngest(ledger, index, quiet),
    undefined,
    undefined,
    opts.own ? createOwnInboxResolver({ inboxId: client.inboxId }) : undefined,
  )
  parking = new ParkingRequestReceiver(receiver, storage)
  const received: Received[] = []
  const recorded: RequestReceiverLike = {
    process: async (input) => {
      const result = await parking!.process(input)
      received.push({ kind: input.content.kind, senderInboxId: input.senderInboxId, result })
      return result
    },
  }
  const driver = new XmtpInboxReceiverDriver({
    xmtp: nodeInbox(client),
    requestReceiver: recorded,
    currentAccount: async () => ({ tag: TAG_A, l2Address: A_L2, rollupId: NETWORK_ID }),
    asyncStorage: storage,
    logger: quiet,
  })
  return { index, requests, ledger, signatures, received, poll: () => driver.pollOnce() }
}

/** Pays the pot out 100 / 400. */
const closeProposal = () => newPotProposal("close", 2, { shares: [100n, 400n], slotsTotal: 500n })

describe("self-sync through the wallet over the XMTP dev network", () => {
  const dir = mkdtempSync(join(tmpdir(), "xmtp-self-sync-ww-"))
  const a = eoaSigner(generatePrivateKey())
  const b = eoaSigner(generatePrivateKey())
  const mskA = Fr.random()
  const mskB = Fr.random()
  const nodeBuffer = globalThis.Buffer
  let a1: NodeClient
  let a2: NodeClient
  let b1: NodeClient
  let B_L2: string
  let pubkeyA: string
  const sentByA1: string[] = []
  const sentByB1: string[] = []

  // Filled by installation 1's sends, read by the later checks.
  let groupId: string
  let expenseId: string
  let fragment: string
  let potAddress: string
  let second: ReturnType<typeof device>

  /** Waits until `client` holds every id in its DM with `peer`; returns their sender inbox ids. */
  const holds = (client: NodeClient, peer: NodeClient, ids: string[]) =>
    waitFor(async () => {
      const messages = (await (await dmWith(client, peer.inboxId))?.messages()) ?? []
      const found = ids.map((id) => messages.find((m) => m.id === id))
      return found.every(Boolean) ? found.map((m) => m!.senderInboxId) : null
    }, `${ids.length} messages on installation ${client.installationId.slice(0, 8)}`)

  beforeAll(async () => {
    // The wallet installs the `buffer` polyfill as the global; the sdk's hashing relies on it.
    globalThis.Buffer = PolyfillBuffer as unknown as typeof globalThis.Buffer
    A_L2 = (await AztecAddress.random()).toString()
    B_L2 = (await AztecAddress.random()).toString()
    pubkeyA = encodePotPubkey(await derivePotSigningPubkey(mskA))
    h.registry.set(TAG_A, { l2Address: A_L2, xmtpAddress: a.address })
    h.registry.set(TAG_B, { l2Address: B_L2, xmtpAddress: b.address })
    h.masterSecret = mskA
    setActiveNetworkId(NETWORK_ID)
    // Boot state: an empty contact book.
    ContactStorage.get(memStorage())
    // Every installation exists before the DM does, so all of them are in it from the start.
    a1 = await createInstallation(a.signer, join(dir, "a1.db3"))
    a2 = await createInstallation(a.signer, join(dir, "a2.db3"))
    b1 = await createInstallation(b.signer, join(dir, "b1.db3"))
    setXmtpSender(nodeSender(a1, sentByA1), a.address)
  })

  beforeEach(async () => {
    // The test setup opens an empty wallet store per test; both installations are this account.
    await saveWalletIdentity({ address: A_L2, handle: TAG_A, claimedAt: 1 })
  })

  afterAll(() => {
    setXmtpSender(null)
    globalThis.Buffer = nodeBuffer
    rmSync(dir, { recursive: true, force: true })
  })

  it("shares one inbox across two installations", () => {
    expect(a2.inboxId).toBe(a1.inboxId)
    expect(a2.installationId).not.toBe(a1.installationId)
  })

  it("lands what installation 1 sends on installation 2 as its own, and as a duplicate on 1", async () => {
    // ── Installation 1, through the app's own actions ─────────────────────────────────────────
    const first = { index: localIndex(), requests: memoryRequests() }
    const xmtp: GroupXmtpDeps = {
      broadcaster: new RequestBroadcaster(nodeSender(a1, sentByA1)),
      resolveXmtpAddress,
      sendOrQueue,
      requesterTag: TAG_A,
      networkId: NETWORK_ID,
      token: TOKEN,
      store: first.requests,
      origin: ORIGIN,
    }
    const group = rememberGroup(first.index, {
      groupId: newPotDraftId(),
      name: "Ski trip",
      members: [
        { tag: TAG_A, address: A_L2, signerPubkey: await ownPotSigningPubkey() },
        { tag: TAG_B },
      ],
      role: "created",
    })
    groupId = group.groupId
    // The cost goes out before the invite, so installation 2 parks it until the group arrives.
    const { expense, deliveries } = await addExpense(group, TAG_A, {
      id: `e-${Date.now()}`,
      groupId,
      payerTag: TAG_A,
      description: "Cabin",
      amount: 6_000_000n,
      between: [TAG_A, TAG_B],
      splitKind: "equal",
      recordedAt: Date.now(),
      recordedBy: TAG_A,
    })
    expenseId = expense.id
    expect(deliveries).toEqual([{ tag: TAG_B, delivered: true }])
    expect(await sendGroupInvites(group, xmtp)).toMatchObject([{ tag: TAG_B, delivered: true }])

    const params: PaylinkParams = {
      paylinkType: "paylinkSplit",
      secret: Fr.random(),
      classId: Fr.random(),
      fallbackKeyHash: Fr.random(),
      chainId: CHAIN_ID,
      rollupVersion: ROLLUP_VERSION,
      members: [AztecAddress.fromStringUnsafe(A_L2), AztecAddress.fromStringUnsafe(B_L2)],
      signerPubkeys: [await derivePotSigningPubkey(mskA), await derivePotSigningPubkey(mskB)],
      memberTags: [TAG_A, TAG_B],
      name: "Flights",
      potMode: "multisig",
      potThreshold: 2,
      potExpiresAt: 0n,
      potToken: await AztecAddress.random(),
      potArrivalPortal: EthAddress.random(),
    }
    fragment = encodePaylinkInline(params)
    potAddress = (await paylinkEscrowAddress(fragment, params)).toString()
    rememberLink(first.index, {
      fragment,
      flavor: "split",
      role: "created",
      detail: "2 members",
      name: "Flights",
    })
    const shared = await sharePotWithMembers(
      newPotDraftId(),
      [{ tag: TAG_B, name: TAG_B, address: B_L2 }],
      `${ORIGIN}/link#${fragment}`,
      2,
      xmtp,
      "Flights",
    )
    expect(shared).toMatchObject([{ tag: TAG_B, delivered: true }])
    const { signed } = await signPotProposals(
      { wallet, account: { getAddress: () => AztecAddress.fromStringUnsafe(A_L2) } } as never,
      fragment,
      [closeProposal()],
    )
    expect(signed).toHaveLength(1)
    expect(sentByA1).toHaveLength(4)

    // ── Installation 2 ────────────────────────────────────────────────────────────────────────
    expect(await holds(a2, b1, sentByA1)).toEqual(sentByA1.map(() => a2.inboxId))
    second = device(a2, { own: true })
    await second.poll()
    expect(
      second.received.map(({ kind, senderInboxId, result }) => [kind, senderInboxId, result]),
    ).toEqual([
      ["group-expense", a2.inboxId, { status: "ignored", reason: "unknown-group" }],
      ["request", a2.inboxId, { status: "accepted", kind: "request" }],
      ["request", a2.inboxId, { status: "accepted", kind: "request" }],
      ["pot-signature", a2.inboxId, { status: "accepted", kind: "pot-signature" }],
    ])
    expect(listGroups(second.index)).toMatchObject([
      {
        groupId,
        name: "Ski trip",
        role: "created",
        members: [{ tag: TAG_A, address: A_L2, signerPubkey: pubkeyA }, { tag: TAG_B }],
      },
    ])
    expect(await second.requests.get(potInviteRequestId(groupId, TAG_B))).toMatchObject({
      direction: "outgoing",
      status: "pending",
      contactTag: TAG_B,
      potKind: "group",
    })
    // The parked cost replays once the group exists.
    await vi.waitFor(async () =>
      expect((await second.ledger.listExpenses(groupId)).map((e) => e.id)).toEqual([expenseId]),
    )
    expect(listLinkRecords(second.index)).toMatchObject([
      { fragment, flavor: "split", role: "created" },
    ])
    expect(await second.signatures.list(potAddress)).toMatchObject([
      { memberIndex: 0, pubkey: pubkeyA, signature: signed[0]!.signature, mine: true },
    ])

    // ── Installation 1 reads its own copies: nothing is counted twice ─────────────────────────
    expect(await holds(a1, b1, sentByA1)).toEqual(sentByA1.map(() => a1.inboxId))
    const sender = device(a1, {
      own: true,
      index: first.index,
      requests: first.requests,
      ledger: GroupLedgerStore.get(),
      signatures: PotSignatureStore.get(),
    })
    await sender.poll()
    expect(sender.received.map((r) => r.result)).toEqual([
      { status: "duplicate" },
      { status: "duplicate" },
      { status: "duplicate" },
      { status: "duplicate" },
    ])
    expect(listGroups(first.index)).toHaveLength(1)
    expect(await GroupLedgerStore.get().listExpenses(groupId)).toHaveLength(1)
    expect(listLinkRecords(first.index)).toHaveLength(1)
    expect(await PotSignatureStore.get().list(potAddress)).toHaveLength(1)
  })

  it("lands none of it on installation 2 without its own inbox", async () => {
    const control = device(a2, { own: false })
    await control.poll()
    expect(control.received.map(({ kind, result }) => [kind, result])).toEqual([
      ["group-expense", { status: "ignored", reason: "unknown-group" }],
      ["request", { status: "ignored", reason: "sender-binding-mismatch" }],
      ["request", { status: "ignored", reason: "sender-binding-mismatch" }],
      ["pot-signature", { status: "ignored", reason: "unknown-pot" }],
    ])
    expect(listGroups(control.index)).toEqual([])
    expect(listLinkRecords(control.index)).toEqual([])
    expect(await control.ledger.listExpenses(groupId)).toEqual([])
    expect(await control.signatures.list(potAddress)).toEqual([])
  })

  it("refuses the same messages sent from the peer's inbox", async () => {
    const forgedGroup = newPotDraftId()
    const forgedExpense = {
      id: `e-forged-${Date.now()}`,
      groupId,
      payerTag: TAG_A,
      description: "Pay me",
      amount: 9_000_000n,
      between: [TAG_A, TAG_B],
      splitKind: "equal" as const,
      recordedAt: Date.now(),
      recordedBy: TAG_A,
    }
    const proposal = closeProposal()
    const potSig = await signPotProposal({
      masterSecret: mskA,
      potAddress: AztecAddress.fromStringUnsafe(potAddress),
      chainId: new Fr(CHAIN_ID),
      version: new Fr(ROLLUP_VERSION),
      proposal,
    })
    // Each claims this wallet; the signed ones carry its real signatures.
    const forged: AztecPaymentRequestContent[] = [
      buildPaymentRequest({
        requestId: potInviteRequestId(forgedGroup, TAG_B),
        requesterTag: TAG_A,
        amountAtomic: "0",
        token: TOKEN,
        networkId: NETWORK_ID,
        note: "Group invite (2 members)",
        invite: "split-pot",
        potKind: "group",
        link: groupManifestUrl(ORIGIN, {
          groupId: forgedGroup,
          members: [{ tag: TAG_A, address: A_L2, signerPubkey: pubkeyA }, { tag: TAG_B }],
        }),
      }),
      buildGroupExpense({
        groupId,
        expenseId: forgedExpense.id,
        payerTag: TAG_A,
        description: forgedExpense.description,
        amountAtomic: forgedExpense.amount,
        between: forgedExpense.between,
        splitKind: "equal",
        recordedAt: forgedExpense.recordedAt,
        recordedBy: TAG_A,
        signature: await signExpense(mskA, forgedExpense),
      }),
      buildPaymentRequest({
        requestId: potLinkRequestId(newPotDraftId()),
        requesterTag: TAG_A,
        amountAtomic: "0",
        token: TOKEN,
        networkId: NETWORK_ID,
        note: "Pot shared (2 members)",
        link: `${ORIGIN}/link#${fragment}`,
        potKind: "pot",
      }),
      buildPotSignature({
        potAddress,
        networkId: NETWORK_ID,
        proposalHash: potSig.proposalHash,
        proposal: potProposalToWire(proposal),
        memberIndex: 0,
        senderTag: TAG_A,
        signature: potSig.signature,
      }),
    ]
    for (const content of forged) sentByB1.push(await sendRequest(b1, a.address, content))

    expect(await holds(a2, b1, sentByB1)).toEqual(sentByB1.map(() => b1.inboxId))
    const before = second.received.length
    await second.poll()
    const fresh = second.received.slice(before)
    expect(
      fresh.filter((r) => r.senderInboxId === b1.inboxId).map(({ kind, result }) => [kind, result]),
    ).toEqual([
      ["request", { status: "ignored", reason: "sender-binding-mismatch" }],
      ["group-expense", { status: "ignored", reason: "sender-binding-mismatch" }],
      ["request", { status: "ignored", reason: "sender-binding-mismatch" }],
      ["pot-signature", { status: "ignored", reason: "sender-binding-mismatch" }],
    ])
    // The peer opened its own DM, which XMTP stitches to the first: its history reads again, as duplicates.
    for (const r of fresh.filter((r) => r.senderInboxId !== b1.inboxId)) {
      expect(r).toMatchObject({ senderInboxId: a2.inboxId, result: { status: "duplicate" } })
    }
    expect(loadGroup(second.index, forgedGroup)).toBeNull()
    expect(listGroups(second.index)).toHaveLength(1)
    expect((await second.ledger.listExpenses(groupId)).map((e) => e.id)).toEqual([expenseId])
    expect(listLinkRecords(second.index)).toHaveLength(1)
    expect(await second.signatures.list(potAddress)).toHaveLength(1)
  })
})
