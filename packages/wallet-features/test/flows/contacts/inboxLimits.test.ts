import { describe, expect, it } from "vitest"
import { AztecPaymentRequestCodec } from "@obsidion/sdk"
import {
  createContacts,
  createRequests,
  createXmtpCursors,
  encodeRecord,
  memoryBackend,
  memoryStore,
  normalizeTag,
  openDatabase,
  type IdentityView,
  type InboxConversation,
  type InboxMessage,
  type MemoryBackend,
  type StoredRequest,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import { openInboxDriver, type InboxClient } from "../../../src/flows/contacts/inbox"

const NOW = 1_700_000_000_000
const BOB: WalletIdentity = { handle: "bob", address: `0x${"22".repeat(32)}`, claimedAt: 0 }
const TOKEN = `0x${"33".repeat(32)}`
const PREFIX = "acct/requests/"
const PER_SENDER = { count: 20, bytes: 16 * 1024 }
const ACCOUNT = { count: 500, bytes: 256 * 1024 }

const codec = new AztecPaymentRequestCodec()
const bytesOf = (text: string) => new TextEncoder().encode(text).length
const requestId = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
const xmtpAddress = (tag: string) =>
  `0x${[...tag]
    .map((c) => c.charCodeAt(0).toString(16))
    .join("")
    .padEnd(40, "0")
    .slice(0, 40)}`

const content = (n: number, tag: string, over: Record<string, unknown> = {}) => ({
  kind: "request",
  requestId: requestId(n),
  requesterTag: tag,
  amountAtomic: "1000000",
  token: TOKEN,
  decimals: 6,
  networkId: "aztec-dev",
  ...over,
})

function wire(n: number, body: Record<string, unknown>): InboxMessage {
  const bytes = new TextEncoder().encode(JSON.stringify(body))
  return {
    id: `msg-${n}`,
    sentNs: BigInt(NOW - 1_000_000 + n) * 1_000_000n,
    contentTypeId: "obsidion.xyz/payment-request:1.0",
    content: () => {
      try {
        return codec.decode({ type: codec.contentType, parameters: {}, content: bytes })
      } catch {
        return undefined
      }
    },
  }
}

function fakeClient(dms: Record<string, InboxMessage[]>) {
  const conversations: InboxConversation[] = Object.keys(dms).map((tag) => ({ id: `dm-${tag}` }))
  const tagOf = (c: InboxConversation) => c.id.slice(3)
  const after = async (c: InboxConversation, sentNs: number | bigint) => {
    const messages = (dms[tagOf(c)] ?? []).filter((m) => BigInt(m.sentNs) > BigInt(sentNs))
    client.served += messages.length
    return messages
  }
  const client: InboxClient & { installationId: string; served: number } = {
    served: 0,
    installationId: "install-A",
    isFirstInstallation: false,
    isReady: () => true,
    listConversations: async () => conversations,
    messagesAfter: after,
    messagesAfterLocal: after,
    syncAllConversations: async () => ({ numEligible: conversations.length, numSynced: 0 }),
    findConversation: async (id) => conversations.find((c) => c.id === id),
    subscribeAllMessages: async () => () => {},
    getDmPeerAddresses: async (c) => [xmtpAddress(tagOf(c))],
    sendSyncRequest: async () => {},
    sendSyncArchive: async () => {},
    processSyncArchive: async () => {},
    syncAllDeviceSyncGroups: async () => {},
  }
  return client
}

const payments = () => memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly

async function openRequests(backend: MemoryBackend) {
  const requests = createRequests({
    milestones: { reached: () => true },
    db: openDatabase(backend),
    payments: payments(),
  })
  await requests.ready
  await requests.all()
  return requests
}

async function receive(backend: MemoryBackend, dms: Record<string, InboxMessage[]>) {
  const client = fakeClient(dms)
  const db = openDatabase(backend)
  const requests = createRequests({ milestones: { reached: () => true }, db, payments: payments() })
  const driver = await openInboxDriver(client, new AbortController().signal, {
    networkId: "aztec-dev",
    identity: {
      ...memoryStore<IdentityView>({ value: BOB, loaded: true, failed: false }).readonly,
      ready: Promise.resolve(),
    },
    requests,
    contacts: createContacts({ db, now: () => NOW }),
    xmtpCursors: createXmtpCursors({ db }),
    deviceSync: false,
    historyImport: async () => {},
    verifyTag: async (tag) => {
      const bare = normalizeTag(tag)
      return bare ? { xmtpAddress: xmtpAddress(bare) } : null
    },
    allowNonContactRequests: () => true,
    now: () => NOW,
  })
  const drain = async () => {
    for (let polls = 0; polls < 1_000; polls++) {
      const before = client.served
      await driver.pollOnce()
      if (client.served === before) return
    }
    throw new Error("the inbox never ran out of messages")
  }
  await drain()
  return { requests, client, driver, drain }
}

function saved(backend: MemoryBackend, tag?: string) {
  const rows = [...backend.entries]
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([, raw]) => ({ raw, row: JSON.parse(raw) as StoredRequest }))
    .filter(({ row }) => row.direction === "incoming" && (!tag || row.contactTag === tag))
  return {
    ids: rows.map(({ row }) => row.id).sort(),
    count: rows.length,
    bytes: rows.reduce((sum, { raw }) => sum + bytesOf(raw), 0),
  }
}

function preload(backend: MemoryBackend, rows: StoredRequest[]) {
  for (const row of rows) backend.entries.set(`${PREFIX}${row.id}`, encodeRecord(row))
  backend.entries.set("acct/meta/requests", "3")
}

const old = (n: number, tag: string): StoredRequest => ({
  id: requestId(n),
  contactTag: tag,
  asset: "USDC",
  direction: "incoming",
  status: "pending",
  createdAt: NOW - 10_000_000 + n,
  kind: "contact",
  tokenAddress: TOKEN,
  amountAtomic: "1000000",
  tokenDecimals: 6,
  networkId: "aztec-dev",
})

describe("incoming request limits", () => {
  it("never stores a request whose fields break the wire caps, and stores a normal one from the same sender", async () => {
    const backend = memoryBackend()
    await receive(backend, {
      mallory: [
        wire(1, {
          ...content(1, "mallory"),
          amountAtomic: "9".repeat(60_000),
          token: `0x${"a".repeat(59_998)}`,
          networkId: "n".repeat(60_000),
        }),
        wire(2, content(2, `${" ".repeat(100_000)}mallory`)),
        wire(3, content(3, "mallory")),
      ],
    })

    expect(saved(backend).ids).toEqual([requestId(3)])
  })

  it("keeps one non-contact's newest 20 requests, after a reload too", async () => {
    const backend = memoryBackend()
    const sent = PER_SENDER.count + 5
    const messages = Array.from({ length: sent }, (_, i) => wire(i + 1, content(i + 1, "spammer")))
    await receive(backend, { spammer: messages })

    const kept = saved(backend, "spammer")
    expect(kept.ids).toEqual(
      Array.from({ length: PER_SENDER.count }, (_, i) => requestId(i + 6)).sort(),
    )
    expect(kept.bytes).toBeLessThanOrEqual(PER_SENDER.bytes)
    const reloaded = (await (await openRequests(backend)).all()).filter(
      (r) => r.contactTag === "spammer",
    )
    expect(reloaded.map((r) => r.id).sort()).toEqual(kept.ids)
  })

  it("keeps the account's newest 500 requests from several senders, after a reload too", async () => {
    const backend = memoryBackend()
    const senders = 26
    const each = 19
    const tags = Array.from({ length: senders }, (_, s) => `sender${s}`)
    preload(
      backend,
      tags.flatMap((tag, s) => Array.from({ length: each }, (_, i) => old(s * each + i + 1, tag))),
    )
    const late = ["late0", "late1", "late2"]
    const first = senders * each + 1
    await receive(
      backend,
      Object.fromEntries(
        late.map((tag, s) => [
          tag,
          Array.from({ length: 5 }, (_, i) => wire(i + 1, content(first + s * 5 + i, tag))),
        ]),
      ),
    )

    const kept = saved(backend)
    expect(kept.count).toBe(ACCOUNT.count)
    expect(kept.bytes).toBeLessThanOrEqual(ACCOUNT.bytes)
    for (const tag of late) expect(saved(backend, tag).count).toBe(5)
    expect(kept.ids).not.toContain(requestId(1))
    const reloaded = await (await openRequests(backend)).all()
    expect(
      reloaded
        .filter((r) => r.direction === "incoming")
        .map((r) => r.id)
        .sort(),
    ).toEqual(kept.ids)
  })

  it("keeps only a declined request's id, sender and date, and reads its re-delivery after a replay as a duplicate", async () => {
    const backend = memoryBackend()
    const { requests, client, drain } = await receive(backend, {
      stranger: [
        wire(
          1,
          content(1, "stranger", { tokenSymbol: "USDC", note: "Rent", expiresAt: NOW + 60_000 }),
        ),
      ],
    })
    expect((await requests.decline(requestId(1))).applied).toBe(true)

    const declined: StoredRequest = {
      id: requestId(1),
      contactTag: "stranger",
      amountAtomic: "0",
      tokenDecimals: 6,
      asset: "USDC",
      direction: "incoming",
      status: "declined",
      createdAt: NOW - 1_000_000 + 1,
      kind: "contact",
    }
    expect(await requests.get(requestId(1))).toEqual(declined)

    client.installationId = "install-B"
    await drain()
    expect(saved(backend).count).toBe(1)
    expect(await (await openRequests(backend)).get(requestId(1))).toEqual(declined)
  })
})
