/**
 * Self-sync on the XMTP dev network: one inbox with two installations (one user, two devices) and a
 * peer. What installation 1 sends the peer reaches installation 2 with its own inbox as the sender,
 * and the real driver and receiver land it there; a copy the peer forwards does not land.
 *
 * Needs only egress to grpc.dev.xmtp.network:443. Synthetic identities only.
 *   pnpm test:e2e:xmtp-self-sync
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Buffer as PolyfillBuffer } from "buffer"
import { generatePrivateKey } from "viem/accounts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  buildGroupMessage,
  buildPaymentRequest,
  derivePotSigningPubkey,
  encodePotPubkey,
  type AztecPaymentRequestContent,
} from "@obsidion/sdk"
import { GroupLedgerStore } from "../../src/core/storages/GroupLedgerStore"
import { signMessage, verifyMessageSignature } from "../../src/core/services/groups/ledgerSigning"
import { GroupLedgerIngest, schnorrGroupEntryVerifier } from "../../src/xmtp/GroupLedgerIngest"
import { RequestReceiver } from "../../src/xmtp/RequestReceiver"
import { XmtpInboxReceiverDriver, type RequestReceiverLike } from "../../src/xmtp/inboxDriver"
import type {
  IncomingRequestInput,
  OwnInboxResolver,
  RequestReceiveStatus,
  RequestStoreWrites,
} from "../../src/xmtp/requestReceiverTypes"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import {
  createInstallation,
  dmWith,
  eoaSigner,
  nodeInbox,
  sendRequest,
  type NodeClient,
} from "./support/nodeInbox"

const TAG_A = "selfsync-a"
const TAG_B = "selfsync-b"
const A_L2 = "0x" + "0a".repeat(32)
const B_L2 = "0x" + "0b".repeat(32)
const GROUP = `selfsync-${Date.now()}`

/** The sdk hashes with the `buffer` package; line the global up with it only while signing. */
async function withPolyfillBuffer<T>(fn: () => Promise<T>): Promise<T> {
  const nodeBuffer = globalThis.Buffer
  globalThis.Buffer = PolyfillBuffer as unknown as typeof globalThis.Buffer
  try {
    return await fn()
  } finally {
    globalThis.Buffer = nodeBuffer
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

/** Records every receiver result so a test can assert what the pipeline decided. */
function recording(inner: RequestReceiverLike) {
  const results: { kind: string; senderInboxId?: string; result: RequestReceiveStatus }[] = []
  const receiver: RequestReceiverLike = {
    process: async (input) => {
      const result = await inner.process(input)
      results.push({ kind: input.content.kind, senderInboxId: input.senderInboxId, result })
      return result
    },
  }
  return { receiver, results }
}

const noStore: RequestStoreWrites = {
  addIncomingRequest: async () => ({ inserted: true }),
  applyStatus: async () => ({ applied: false }),
}

describe("self-sync over the XMTP dev network", () => {
  const dir = mkdtempSync(join(tmpdir(), "xmtp-self-sync-"))
  const a = eoaSigner(generatePrivateKey())
  const b = eoaSigner(generatePrivateKey())
  const msk = Fr.random()
  let a1: NodeClient
  let a2: NodeClient
  let b1: NodeClient
  let pubkeyA: string
  let pubkeyB: string

  const identities: Record<string, { xmtpAddress: string; l2Address: string }> = {
    [TAG_A]: { xmtpAddress: a.address, l2Address: A_L2 },
    [TAG_B]: { xmtpAddress: b.address, l2Address: B_L2 },
  }
  const binding = { resolveTagIdentity: async (tag: string) => identities[tag] ?? null }
  const roster = () => ({
    memberTags: [TAG_A, TAG_B],
    signerPubkeys: [pubkeyA, pubkeyB],
    memberAddresses: [A_L2, B_L2],
  })
  const verifier = {
    ...schnorrGroupEntryVerifier,
    verifyMessage: (m: Parameters<typeof verifyMessageSignature>[0], pk: string) =>
      withPolyfillBuffer(() => verifyMessageSignature(m, pk)),
  }

  /** Installation `client`'s receive pipeline; `own` is what the app wires from its own inbox. */
  function pipeline(client: NodeClient, own?: OwnInboxResolver, store?: GroupLedgerStore) {
    const ledger = store ?? new GroupLedgerStore(new InMemoryStorageAdapter())
    const ingest = new GroupLedgerIngest(
      ledger,
      { resolveGroupRoster: async (id) => (id === GROUP ? roster() : null) },
      binding,
      undefined,
      verifier,
    )
    const { receiver, results } = recording(
      new RequestReceiver(
        noStore,
        undefined,
        undefined,
        undefined,
        undefined,
        ingest,
        undefined,
        undefined,
        own,
      ),
    )
    const driver = new XmtpInboxReceiverDriver({
      xmtp: nodeInbox(client),
      requestReceiver: receiver,
      currentAccount: async () => ({ tag: TAG_A, l2Address: A_L2, rollupId: "0xrollup" }),
      asyncStorage: new InMemoryStorageAdapter(),
      logger: { log: () => undefined, warn: () => undefined },
    })
    return { ledger, driver, results }
  }

  const ownOf = (client: NodeClient): OwnInboxResolver => ({
    resolveOwnInbox: async () => ({ inboxId: client.inboxId, tag: TAG_A, l2Address: A_L2 }),
  })

  const signedMessage = async (id: string, text: string) => {
    const draft = { groupId: GROUP, id, text, sentBy: TAG_A, sentAt: Date.now() }
    const signature = await withPolyfillBuffer(() => signMessage(msk, draft))
    return buildGroupMessage({
      groupId: GROUP,
      messageId: id,
      text,
      sentBy: TAG_A,
      sentAt: draft.sentAt,
      signature,
    })
  }

  /** Waits until installation `client` holds message `id` in its DM with `peer`. */
  const delivered = (client: NodeClient, peer: NodeClient, id: string) =>
    waitFor(async () => {
      const dm = await dmWith(client, peer.inboxId)
      return (await dm?.messages())?.find((m) => m.id === id)
    }, `message ${id} on installation ${client.installationId.slice(0, 8)}`)

  beforeAll(async () => {
    pubkeyA = encodePotPubkey(await withPolyfillBuffer(() => derivePotSigningPubkey(msk)))
    pubkeyB = encodePotPubkey(await withPolyfillBuffer(() => derivePotSigningPubkey(Fr.random())))
    // Every installation exists before the DM does, so all of them are in it from the start.
    a1 = await createInstallation(a.signer, join(dir, "a1.db3"))
    a2 = await createInstallation(a.signer, join(dir, "a2.db3"))
    b1 = await createInstallation(b.signer, join(dir, "b1.db3"))
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it("shares one inbox across two installations", () => {
    expect(a2.inboxId).toBe(a1.inboxId)
    expect(a2.installationId).not.toBe(a1.installationId)
  })

  let first: AztecPaymentRequestContent
  let firstId: string

  it("delivers a message installation 1 sends the peer to installation 2, as its own inbox's", async () => {
    first = await signedMessage("m1", "Booked the cabin")
    firstId = await sendRequest(a1, b.address, first)
    const copy = await delivered(a2, b1, firstId)
    expect(copy.senderInboxId).toBe(a2.inboxId)
    expect(copy.content).toEqual(first)
  })

  it("lands it on installation 2 through the real driver; without its own inbox it is dropped", async () => {
    const control = pipeline(a2)
    await control.driver.pollOnce()
    expect(control.results.find((r) => r.kind === "group-message")?.result).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect((await control.ledger.listChat(GROUP)).messages).toEqual([])

    const second = pipeline(a2, ownOf(a2))
    await second.driver.pollOnce()
    const landed = second.results.find((r) => r.kind === "group-message")
    expect(landed).toMatchObject({
      senderInboxId: a2.inboxId,
      result: { status: "accepted", kind: "group-message" },
    })
    expect((await second.ledger.listChat(GROUP)).messages.map((m) => m.id)).toEqual(["m1"])
  })

  it("reads as a duplicate on the installation that sent it", async () => {
    const store = new GroupLedgerStore(new InMemoryStorageAdapter())
    // The app stores its own entry before it sends it.
    const draft = first as unknown as { sentAt: number; signature: string; text: string }
    await store.addMessage(GROUP, {
      groupId: GROUP,
      id: "m1",
      text: draft.text,
      sentBy: TAG_A,
      sentAt: draft.sentAt,
      signature: draft.signature,
    })
    const sender = pipeline(a1, ownOf(a1), store)
    await waitFor(async () => (await dmWith(a1, b1.inboxId)) !== undefined, "the sender's DM")
    await sender.driver.pollOnce()
    expect(sender.results.find((r) => r.kind === "group-message")).toMatchObject({
      senderInboxId: a1.inboxId,
      result: { status: "duplicate" },
    })
    expect((await store.listChat(GROUP)).messages).toHaveLength(1)
  })

  it("drops an entry signed by its key that the peer forwards from the peer's inbox", async () => {
    const forwarded = await signedMessage("m2", "Pay me")
    const forwardedId = await sendRequest(b1, a.address, forwarded)
    const copy = await delivered(a2, b1, forwardedId)
    expect(copy.senderInboxId).toBe(b1.inboxId)

    const second = pipeline(a2, ownOf(a2))
    await second.driver.pollOnce()
    const results = second.results.filter((r) => r.kind === "group-message")
    expect(results.find((r) => r.senderInboxId === b1.inboxId)?.result).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect((await second.ledger.listChat(GROUP)).messages.map((m) => m.id)).toEqual(["m1"])
  })

  it("hands its own group invite to recordOwnRequest, past the sender policy and binding", async () => {
    const invite = buildPaymentRequest({
      requestId: `pot-invite-1700000000000-selfsy-${TAG_B}`,
      requesterTag: TAG_A,
      amountAtomic: "0",
      token: { address: "0x" + "33".repeat(32), symbol: "zkUSD", decimals: 6 },
      networkId: "aztec-testnet",
      note: "Group invite (2 members)",
      invite: "split-pot",
      potKind: "group",
      link: `https://wallet.test/groups#g1.1700000000000-selfsy..${TAG_A}::~${TAG_B}::`,
    })
    const inviteId = await sendRequest(a1, b.address, invite)
    await delivered(a2, b1, inviteId)

    const own: IncomingRequestInput[] = []
    const gates: string[] = []
    const receiver = new RequestReceiver(
      {
        ...noStore,
        addIncomingRequest: async () => {
          throw new Error("an own request must not land as incoming")
        },
        recordOwnRequest: async (input) => (own.push(input), { inserted: true }),
      },
      undefined,
      { resolveXmtpBinding: async (tag) => (gates.push(`binding:${tag}`), null) },
      { admitsRequester: async (tag) => (gates.push(`policy:${tag}`), false) },
      undefined,
      undefined,
      undefined,
      undefined,
      ownOf(a2),
    )
    const driver = new XmtpInboxReceiverDriver({
      xmtp: nodeInbox(a2),
      requestReceiver: receiver,
      currentAccount: async () => ({ tag: TAG_A, l2Address: A_L2, rollupId: "0xrollup" }),
      asyncStorage: new InMemoryStorageAdapter(),
      logger: { log: () => undefined, warn: () => undefined },
    })
    await driver.pollOnce()
    expect(own).toHaveLength(1)
    expect(own[0]).toMatchObject({
      requestId: invite.requestId,
      requesterTag: TAG_A,
      invite: "split-pot",
      potKind: "group",
    })
    expect(gates).toEqual([])
  })
})
