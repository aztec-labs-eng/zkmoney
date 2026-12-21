/**
 * U10 — web inbox adapters + chain-native ingest. Pure-module tests: the scanner and receivers run
 * against fakes for the event source / registry, and against the real web store adapters over
 * in-memory storage.
 */

import { describe, expect, it } from "vitest"
import { AztecPaymentRequestCodec, type AztecPaymentRequestContent } from "@obsidion/sdk"
import {
  RequestBroadcaster,
  RequestReceiver,
  createContacts,
  createRequests,
  memoryStore,
  transferEvents,
  type TransferEvents,
  WalletError,
  createTransfers,
  memoryBackend,
  openDatabase,
  type Database,
  type Transfers,
  type TokenTransaction,
  approvedContactTags,
  contactRowFromEntry,
  isFromNonContact,
  isPaymentContactEntry,
  type Contact,
  type IStorageAdapter,
  type ScannedTransferEvent,
  createTagForwardResolver,
} from "@obsidion/front-core/headless"
import {
  createContactsByL2,
  createRequestSenderPolicy,
  createRequestStoreWrites,
} from "../../../src/flows/contacts/inboxPorts"

const testContacts = () =>
  createContacts({ db: openDatabase(memoryBackend()), now: () => Date.now() })

const memRequests = () =>
  createRequests({
    milestones: { reached: () => true },
    db: openDatabase(memoryBackend()),
    payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly,
  })

const TX_HASH = `0x${"ab".repeat(32)}`
const SENDER_L2 = `0x${"11".repeat(32)}`
const ACCOUNT_L2 = `0x${"22".repeat(32)}`
const TOKEN = `0x${"33".repeat(32)}`

const currentAccount = { tag: "bob", l2Address: ACCOUNT_L2, rollupId: "aztec-dev" }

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
  }
}

/** Each test store's database, which its scan cursor shares. */
const dbOf = new WeakMap<Transfers, Database>()

/** A fresh activity store over memory. */
async function freshTxStorage(_storage: IStorageAdapter): Promise<Transfers> {
  const db = openDatabase(memoryBackend())
  const transfers = createTransfers({ db, now: () => Date.now() })
  dbOf.set(transfers, db)
  return transfers
}

const tags = { resolveL2: async () => ({ l2Address: SENDER_L2 }) }

function scannedEvent(overrides: Partial<ScannedTransferEvent> = {}): ScannedTransferEvent {
  return {
    txHash: TX_HASH,
    from: SENDER_L2,
    to: ACCOUNT_L2,
    amount: "1000000",
    blockNumber: 5,
    senderTag: "alice",
    ...overrides,
  }
}

function scannerOver(
  txStorage: Transfers,
  contacts: ReturnType<typeof createContactsByL2>,
  events: ScannedTransferEvent[],
  resolveL2 = tags.resolveL2,
): TransferEvents {
  return transferEvents({
    now: () => Date.now(),
    source: {
      headBlock: async () => 10,
      listIncoming: async () => events,
      blockTimestampMs: async (b) => b * 1000,
    },
    db: dbOf.get(txStorage)!,
    transactionStore: txStorage,
    tags: { resolveL2 },
    contacts,
    token: { address: TOKEN, symbol: "DAI", decimals: 6 },
  })
}

const scanContext = {
  accountAddress: ACCOUNT_L2,
  accountTag: currentAccount.tag,
  networkId: currentAccount.rollupId,
}

function contactStoreFake(entries: Contact[]) {
  const writes: Contact[] = []
  const approved: string[] = []
  return {
    writes,
    approved,
    all: async () => entries,
    addEntry: async (e: Contact) => {
      writes.push(e)
    },
    mergeContact: async (e: Contact) => {
      writes.push(e)
      return e
    },
    approveContact: async (l2Address: string) => {
      approved.push(l2Address)
      return undefined
    },
  }
}

describe("web chain-native transfer ingest", () => {
  it("ingests a scanned transfer through the real web adapters", async () => {
    const storage = memStorage()
    const txStorage = await freshTxStorage(storage)
    const contacts = contactStoreFake([])
    const scanner = scannerOver(txStorage, createContactsByL2(contacts), [scannedEvent()])
    await scanner.pass(scanContext)

    const row = (await txStorage.byHash(TX_HASH)) as TokenTransaction | undefined
    expect(row).toBeDefined()
    expect(row!.to).toBe("bob")
    // Unknown sender attributes by the registry-verified meta tag and is saved as a contact.
    expect(row!.from).toBe("alice")
    expect(row!.senderL2Address).toBe(SENDER_L2)
    expect(contacts.writes).toEqual([
      { name: "alice", address: SENDER_L2, addressKind: "aztec-l2", tag: "alice", verified: true },
    ])
  })
})

describe("createContactsByL2", () => {
  it("matches only tagged L2 entries by address, case-insensitively", async () => {
    const entries: Contact[] = [
      { name: "eve-l1", address: SENDER_L2, addressKind: "ethereum-l1", tag: "eve" },
      { name: "tagless", address: SENDER_L2 },
      { name: "alice", address: SENDER_L2.toUpperCase(), tag: "alice", addressKind: "aztec-l2" },
    ]
    const contacts = createContactsByL2(contactStoreFake(entries))
    expect(await contacts.findByL2Address(SENDER_L2)).toEqual({ tag: "alice" })
    expect(await contacts.findByL2Address(ACCOUNT_L2)).toBeNull()
  })

  it("names no sender from a scanned code the Registry never confirmed", async () => {
    const scanned: Contact = {
      name: "alice",
      address: SENDER_L2,
      tag: "alice",
      addressKind: "aztec-l2",
      provenance: "qr-scan",
    }
    const unconfirmed = createContactsByL2(
      contactStoreFake([{ ...scanned, verified: false, autoAdded: true }]),
    )
    expect(await unconfirmed.findByL2Address(SENDER_L2)).toBeNull()
    const confirmed = createContactsByL2(contactStoreFake([{ ...scanned, verified: true }]))
    expect(await confirmed.findByL2Address(SENDER_L2)).toEqual({ tag: "alice" })
    const autoAdded = createContactsByL2(
      contactStoreFake([{ ...scanned, verified: true, autoAdded: true }]),
    )
    expect(await autoAdded.findByL2Address(SENDER_L2)).toEqual({ tag: "alice", autoAdded: true })
  })

  it("skips pending-handshake name collisions in registerL2, saves a full contact otherwise, and promotes by address in approveL2", async () => {
    const store = testContacts()
    await store.addEntry({
      name: "A lice",
      address: "0xpending",
      addressKind: "pending-handshake",
      tag: "other",
    })
    const port = createContactsByL2(store)
    await port.registerL2!({ tag: "alice", l2Address: SENDER_L2 })
    expect(await store.all()).toHaveLength(1)

    await port.registerL2!({ tag: "carol", l2Address: SENDER_L2 })
    expect((await store.all()).find((c) => c.tag === "carol")).not.toHaveProperty("autoAdded")

    await store.mergeContact({
      name: "dave",
      address: "0xdave",
      addressKind: "aztec-l2",
      tag: "dave",
      verified: true,
      autoAdded: true,
    })
    await port.approveL2!("0xdave")
    expect((await store.all()).find((c) => c.tag === "dave")?.autoAdded).toBeUndefined()
    expect((await store.all())[0].addressKind).toBe("pending-handshake")
  })
})

describe("createRequestStoreWrites", () => {
  it("dates an incoming request by its send time, never later than now", async () => {
    const now = 1_700_000_000_000
    const requests = memRequests()
    const receiver = new RequestReceiver(createRequestStoreWrites(requests, () => now))
    const content = {
      kind: "request" as const,
      requestId: "req-sent",
      requesterTag: "alice",
      amountAtomic: "1",
      decimals: 6,
      token: TOKEN,
      networkId: "aztec-dev",
    }
    await receiver.process({ content, sentAt: now - 3_600_000 })
    await receiver.process({ content: { ...content, requestId: "req-future" }, sentAt: now + 1 })
    const byId = new Map(requests.view.get().map((r) => [r.id, r.createdAt]))
    expect(byId.get("req-sent")).toBe(now - 3_600_000)
    expect(byId.get("req-future")).toBe(now)
  })

  it("lands an incoming request in the requests store and applies a decline", async () => {
    const requests = memRequests()
    const receiver = new RequestReceiver(createRequestStoreWrites(requests, Date.now))
    const announce = {
      kind: "request" as const,
      requestId: "req-1",
      requesterTag: "alice",
      amountAtomic: "5000000",
      decimals: 6,
      token: TOKEN,
      tokenSymbol: "DAI",
      networkId: "aztec-dev",
      note: "lunch",
    }
    expect((await receiver.process({ content: announce })).status).toBe("accepted")
    // Duplicate delivery is a no-op.
    expect((await receiver.process({ content: announce })).status).toBe("duplicate")

    const rows = requests.view.get()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: "req-1",
      contactTag: "alice",
      asset: "DAI",
      direction: "incoming",
      status: "pending",
      kind: "contact",
      tokenAddress: TOKEN,
      amountAtomic: "5000000",
      tokenDecimals: 6,
      note: "lunch",
      networkId: "aztec-dev",
    })

    const declined = {
      kind: "request-declined" as const,
      requestId: "req-1",
      networkId: "aztec-dev",
    }
    expect((await receiver.process({ content: declined })).status).toBe("accepted")
    const [row] = requests.view.get()
    expect(row.status).toBe("declined")
  })

  it("closes a request its requester cancelled, and never one the account sent", async () => {
    const requests = memRequests()
    const receiver = new RequestReceiver(createRequestStoreWrites(requests, Date.now))
    await receiver.process({
      content: {
        kind: "request",
        requestId: "req-1",
        requesterTag: "alice",
        amountAtomic: "1",
        decimals: 6,
        token: TOKEN,
        networkId: "aztec-dev",
      },
    })
    await requests.add({
      id: "req-mine",
      contactTag: "alice",
      amountAtomic: "1000000",
      tokenDecimals: 6,
      asset: "DAI",
      direction: "outgoing",
      status: "pending",
      createdAt: 1,
      kind: "contact",
    })
    const cancel = (requestId: string) =>
      receiver.process({
        content: { kind: "request-cancelled", requestId, networkId: "aztec-dev" },
      })
    expect((await cancel("req-1")).status).toBe("accepted")
    expect((await cancel("req-mine")).status).toBe("ignored")
    expect(
      requests.view
        .get()
        .map(({ id, status }) => [id, status])
        .sort(),
    ).toEqual([
      ["req-1", "cancelled"],
      ["req-mine", "pending"],
    ])
  })

  it("records a request its requester sent again later as a reminder, never later than now", async () => {
    const now = 1_700_000_000_000
    const requests = memRequests()
    const receiver = new RequestReceiver(createRequestStoreWrites(requests, () => now))
    const content = {
      kind: "request" as const,
      requestId: "req-again",
      requesterTag: "alice",
      amountAtomic: "1",
      decimals: 6,
      token: TOKEN,
      networkId: "aztec-dev",
    }
    const remindedAt = () => requests.view.get()[0].remindedAt
    await receiver.process({ content, sentAt: now - 3_600_000 })
    await receiver.process({ content, sentAt: now - 3_600_000 })
    expect(remindedAt()).toBeUndefined()
    await receiver.process({
      content: { ...content, requesterTag: "mallory" },
      sentAt: now - 60_000,
    })
    expect(remindedAt()).toBeUndefined()
    await receiver.process({ content: { ...content, requesterTag: "Alice" }, sentAt: now - 60_000 })
    expect(remindedAt()).toBe(now - 60_000)
    await receiver.process({ content, sentAt: now + 60_000 })
    expect(remindedAt()).toBe(now)
  })

  it("records no reminder when the request comes again after the phone's clock caught up", async () => {
    let now = 1_700_000_000_000
    const requests = memRequests()
    const receiver = new RequestReceiver(createRequestStoreWrites(requests, () => now))
    const content = {
      kind: "request" as const,
      requestId: "req-replayed",
      requesterTag: "alice",
      amountAtomic: "1",
      decimals: 6,
      token: TOKEN,
      networkId: "aztec-dev",
    }
    // The phone's clock runs five minutes behind the requester's when the request arrives.
    await receiver.process({ content, sentAt: now + 300_000 })
    now += 600_000
    await receiver.process({ content, sentAt: now - 300_000 })
    expect(requests.view.get()[0].remindedAt).toBeUndefined()
  })

  it("records a split payer's claim, dated no later than now, and the address they were shown", async () => {
    const now = 1_000_000
    const requests = memRequests()
    const receiver = new RequestReceiver(createRequestStoreWrites(requests, () => now))
    const requestId = `0x${"0c".repeat(32)}`
    await requests.add({
      id: requestId,
      contactTag: "",
      amountAtomic: "1000000000000000000",
      tokenDecimals: 18,
      asset: "DAI",
      direction: "outgoing",
      status: "pending",
      createdAt: 0,
      kind: "link",
      split: { index: 0, share: 2 },
    })
    const common = { requestId, networkId: "aztec-dev" }
    const sipaAddress = `0x${"ab".repeat(20)}`
    await receiver.process({
      content: { kind: "request-paid-another-way", ...common, method: 4 },
      sentAt: now + 60_000,
    })
    await receiver.process({ content: { kind: "request-deposit-address", ...common, sipaAddress } })
    expect(await requests.get(requestId)).toMatchObject({
      claimedPaid: { method: 4, at: now },
      sipaAddress,
    })
  })

  it("lands a split share's request as a share, and a plain request as a plain one", async () => {
    const sent: AztecPaymentRequestContent[] = []
    const broadcaster = new RequestBroadcaster({
      canMessage: async ([peer]) => ({ [peer]: true }),
      sendRequest: async (_peer, content) => String(sent.push(content)),
    })
    const codec = new AztecPaymentRequestCodec()
    const requests = memRequests()
    const receiver = new RequestReceiver(createRequestStoreWrites(requests, Date.now))
    const announce = {
      recipientXmtpAddress: "0xpeer",
      requesterTag: "alice",
      amountAtomic: "31000000",
      token: { address: TOKEN, symbol: "DAI", decimals: 6 },
      networkId: "aztec-dev",
      note: "Dinner at Taberna",
    }
    await broadcaster.announce({ ...announce, requestId: `0x${"0d".repeat(32)}`, splitShare: true })
    await broadcaster.announce({ ...announce, requestId: `0x${"0e".repeat(32)}` })
    for (const content of sent)
      await receiver.process({ content: codec.decode(codec.encode(content)) })
    expect((await requests.get(`0x${"0d".repeat(32)}`))?.splitShare).toBe(true)
    expect(await requests.get(`0x${"0e".repeat(32)}`)).not.toHaveProperty("splitShare")
  })
})

describe("createRequestSenderPolicy", () => {
  const contacts = (entries: Contact[]) => ({ all: async () => entries })
  const ada: Contact = { name: "Ada", address: SENDER_L2, tag: "ada" }

  it("admits only tagged L2 contacts once they are blocked", async () => {
    const pending: Contact = {
      name: "kai",
      address: "xmtp-handle",
      addressKind: "pending-handshake",
      tag: "kai",
    }
    const policy = createRequestSenderPolicy(contacts([ada, pending]), () => false)
    expect(await policy.admitsRequester("ADA")).toBe(true)
    expect(await policy.admitsRequester("kai")).toBe(false)
    expect(await policy.admitsRequester("mina")).toBe(false)
  })
})

describe("requests from someone who paid the user", () => {
  const announce = {
    kind: "request" as const,
    requestId: "req-alice",
    requesterTag: "alice",
    amountAtomic: "5000000",
    decimals: 6,
    token: TOKEN,
    networkId: "aztec-dev",
  }
  const packet = { content: announce, senderXmtpAddresses: ["0xpeer"] }

  /**
   * Contact book, request store and receiver over one storage, after alice sent 0.01 unasked, or
   * with alice as a row the wallet added (`autoAdded`), as an earlier build saved a sender.
   */
  async function afterTransfer(allowNonContacts: boolean, autoAdded = false) {
    const storage = memStorage()
    const contacts = testContacts()
    const requests = memRequests()
    const receiver = new RequestReceiver(
      createRequestStoreWrites(requests, Date.now),
      undefined,
      { resolveXmtpBinding: async () => "0xpeer" },
      createRequestSenderPolicy(contacts, () => allowNonContacts),
    )
    if (autoAdded) {
      await contacts.mergeContact({
        name: "alice",
        address: SENDER_L2,
        addressKind: "aztec-l2",
        tag: "alice",
        verified: true,
        autoAdded: true,
      })
    } else {
      const txStorage = await freshTxStorage(storage)
      const events = [scannedEvent({ amount: "10000" })]
      await scannerOver(txStorage, createContactsByL2(contacts), events).pass(scanContext)
      expect((await contacts.all()).find((c) => c.tag === "alice")).not.toHaveProperty("autoAdded")
    }
    /** Whether Activity and the inbox read the stored request as from a non-contact. */
    const listedAsNonContact = async () => {
      const rows = (await contacts.all()).filter(isPaymentContactEntry)
      const request = (await requests.get(announce.requestId))!
      return isFromNonContact(request, approvedContactTags(rows.map(contactRowFromEntry)))
    }
    return { contacts, receiver, listedAsNonContact }
  }

  it("are admitted even while non-contacts are blocked, and listed as from a contact", async () => {
    const { receiver, listedAsNonContact } = await afterTransfer(false)
    expect(await receiver.process(packet)).toEqual({ status: "accepted", kind: "request" })
    expect(await listedAsNonContact()).toBe(false)
  })

  it("from a sender an earlier build added are refused while blocked, and admitted once paying a request saves the sender", async () => {
    const { contacts, receiver, listedAsNonContact } = await afterTransfer(false, true)
    expect(await receiver.process(packet)).toEqual({
      status: "ignored",
      reason: "sender-not-admitted",
    })

    // The save contactPay makes when the user pays a request from this sender.
    await contacts.addEntry({ name: "alice", address: SENDER_L2, verified: true, tag: "alice" })
    expect(await receiver.process(packet)).toEqual({ status: "accepted", kind: "request" })
    expect(await listedAsNonContact()).toBe(false)
  })

  it("from a sender an earlier build added are listed as from a non-contact while allowed", async () => {
    const { receiver, listedAsNonContact } = await afterTransfer(true, true)
    expect(await receiver.process(packet)).toEqual({ status: "accepted", kind: "request" })
    expect(await listedAsNonContact()).toBe(true)
  })

  it("promotes an auto-added sender on a synced outgoing send without a recipientTag or registry read", async () => {
    const { contacts, receiver, listedAsNonContact } = await afterTransfer(false, true)
    const [existing] = await contacts.all()
    await contacts.modifyEntry({ ...existing, name: "Ally" }, { address: SENDER_L2 })
    const txStorage = await freshTxStorage(memStorage())
    const sendToAlice = scannedEvent({
      txHash: `0x${"cd".repeat(32)}`,
      from: ACCOUNT_L2,
      to: SENDER_L2,
      senderTag: "bob",
      recipientTag: undefined,
      blockNumber: 6,
    })
    // A failing resolver proves promoting an already-vouched autoAdded contact never hits the registry.
    const scanner = scannerOver(txStorage, createContactsByL2(contacts), [sendToAlice], async () =>
      Promise.reject(new Error("registry down")),
    )
    expect((await scanner.pass(scanContext)).complete).toBe(true)

    const alice = (await contacts.all()).find((c) => c.tag === "alice")
    expect(alice).toMatchObject({ name: "Ally", address: SENDER_L2, verified: true })
    expect(alice?.autoAdded).toBeUndefined()
    expect(await receiver.process(packet)).toEqual({ status: "accepted", kind: "request" })
    expect(await listedAsNonContact()).toBe(false)
  })

  it("adds a synced outgoing send directly as an approved contact without overwriting a local alias", async () => {
    const contacts = testContacts()
    const txStorage = await freshTxStorage(memStorage())
    const sendToAlice = scannedEvent({
      txHash: `0x${"ef".repeat(32)}`,
      from: ACCOUNT_L2,
      to: SENDER_L2,
      senderTag: "bob",
      recipientTag: "alice",
      blockNumber: 6,
    })
    expect(
      (await scannerOver(txStorage, createContactsByL2(contacts), [sendToAlice]).pass(scanContext))
        .complete,
    ).toBe(true)

    const [added] = await contacts.all()
    expect(added).toMatchObject({ name: "alice", tag: "alice", address: SENDER_L2, verified: true })
    expect(added.autoAdded).toBeUndefined()

    await contacts.modifyEntry({ ...added, name: "Ally" }, { address: SENDER_L2 })
    const secondSend = scannedEvent({
      txHash: `0x${"fe".repeat(32)}`,
      from: ACCOUNT_L2,
      to: SENDER_L2,
      senderTag: "bob",
      recipientTag: "alice",
      blockNumber: 7,
    })
    const secondScanner = scannerOver(
      txStorage,
      createContactsByL2(contacts),
      [secondSend],
      async () => Promise.reject(new Error("registry down")),
    )
    expect((await secondScanner.pass(scanContext)).complete).toBe(true)
    expect((await contacts.all())[0].name).toBe("Ally")
  })
})

describe("createTagForwardResolver", () => {
  it("narrows the registry union: resolved → l2Address, notFound → null, invalid tag → null", async () => {
    const resolved = createTagForwardResolver(async () => ({
      status: "resolved",
      account: "0x00000000000000000000000000000000000000aa",
      l2Address: SENDER_L2,
      rollupId: "aztec-dev",
      sipaStealthPublicKey: { x: 1n, y: 2n },
      xmtpAddress: "0x00000000000000000000000000000000000000b0",
    }))
    expect(await resolved.resolveL2("alice", "aztec-dev")).toEqual({ l2Address: SENDER_L2 })

    const notFound = createTagForwardResolver(async () => ({ status: "notFound" }))
    expect(await notFound.resolveL2("ghost", "aztec-dev")).toBeNull()

    const invalid = createTagForwardResolver(async () => {
      throw new WalletError("name.invalid", "bad tag")
    })
    expect(await invalid.resolveL2("BAD!", "aztec-dev")).toBeNull()
  })

  it("rethrows transport failures so the receiver defers", async () => {
    const unreachable = new Error("registry unreachable")
    const down = createTagForwardResolver(async () => {
      throw unreachable
    })
    await expect(down.resolveL2("alice", "aztec-dev")).rejects.toBe(unreachable)
  })
})
