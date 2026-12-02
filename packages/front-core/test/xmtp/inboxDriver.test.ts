import { describe, it, expect, vi } from "vitest"

import {
  XmtpInboxReceiverDriver,
  type CurrentAccountInfo,
  type RequestReceiverLike,
} from "../../src/xmtp/inboxDriver"
import type { XmtpClientManagerLike } from "../../src/xmtp/types"
import type { RequestReceiveStatus } from "../../src/xmtp/requestReceiverTypes"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { createXmtpCursors } from "../../src/engine/messaging/xmtpCursors"
import { LEGACY_XMTP_CURSORS_KEY } from "../../src/storageMigrations/xmtpCursors"

const REQUEST_TYPE = "obsidion.xyz/payment-request:1.0"
const TEXT_TYPE = "xmtp.org/text:1.0"
const CONNECT_BACK_TYPE = "obsidion.xyz/connect-back:1.0"
// The retired transfer lane's content type — now just another unknown content id.
const LEGACY_TRANSFER_TYPE = "obsidion.xyz/aztec-send-transfer:2.0"

/** An account database: each driver, like each page load, opens its own cursor store over it. */
class AccountDb {
  readonly entries: Map<string, string>
  constructor(seed: Record<string, string> = {}) {
    this.entries = new Map(Object.entries(seed))
  }
  cursors() {
    return createXmtpCursors({ db: openDatabase(memoryBackend(this.entries)) })
  }
}

/** The saved cursors, each a number when lossless, as assertions compare them. */
async function saved(db: AccountDb) {
  const map = await db.cursors().load()
  const cursors = Object.entries(map.cursors).map(([id, ns]) => [
    id,
    BigInt(Number(ns)) === ns ? Number(ns) : ns,
  ])
  return { ...map, cursors: Object.fromEntries(cursors) as Record<string, number | bigint> }
}

interface FakeMessage {
  id: string
  sentNs: number | bigint
  contentTypeId: string
  contentValue: any
}

interface FakeConversation {
  id: string
  messages: FakeMessage[]
  consent?: "allowed" | "unknown" | "denied"
  /** Authenticated DM peer address returned by getDmPeerAddresses. */
  peerAddress?: string | null
}

/**
 * Test-only controls layered onto the faked manager: drive the scripted stream
 * (push a message into the registered callback, close it) and read per-method
 * call counts (for the probe's flat-cost assertions in Unit 5). Existing poll
 * tests ignore these extra members; streaming/probe tests use them.
 */
interface FakeXmtpControls {
  /** Fire the registered streamAllMessages callback with a scripted message. */
  pushStreamMessage(message: any): void
  /** Fire the registered onClose callback and tear the stream down. */
  closeStream(): void
  /** Whether a stream subscription is currently live. */
  streamActive(): boolean
  counts: {
    listConversations: number
    syncAllConversations: number
    messagesAfter: number
    messagesAfterLocal: number
    findConversation: number
    subscribeAllMessages: number
  }
}

function buildFakeXmtp(opts: {
  installationId?: string | null
  conversations?: FakeConversation[]
  isReady?: boolean
  listConversationsThrows?: boolean
  messagesAfterThrowsFor?: Set<string>
  syncAllConversationsThrows?: boolean
}): XmtpClientManagerLike & FakeXmtpControls {
  const conversations = opts.conversations ?? []

  // Identity-stable SDK Conversation handles, memoized by id — mirrors the real
  // SDK where list()/findConversation() hand back stable references (the
  // list-derived topic->id map and messagesAfterLocal(conv) rely on this).
  // Lazy so a conversation added to the array after construction is still
  // resolvable, preserving the original fresh-map behavior for existing tests.
  const sdkConvById = new Map<string, any>()
  const getSdkConv = (c: FakeConversation) => {
    let sdk = sdkConvById.get(c.id)
    if (!sdk) {
      sdk = toSdkConversation(c)
      sdkConvById.set(c.id, sdk)
    }
    return sdk
  }

  const counts = {
    listConversations: 0,
    syncAllConversations: 0,
    messagesAfter: 0,
    messagesAfterLocal: 0,
    findConversation: 0,
    subscribeAllMessages: 0,
  }

  let streamCb: ((message: any) => void) | null = null
  let streamOnClose: (() => void) | undefined

  const readAfter = (conv: any, sentNs: number | bigint) => {
    const cid = (conv as any).id as string
    if (opts.messagesAfterThrowsFor?.has(cid)) throw new Error("messagesAfter boom")
    const fake = conversations.find((c) => c.id === cid)
    if (!fake) return []
    return fake.messages.filter((m) => BigInt(m.sentNs) > BigInt(sentNs)).map(toSdkMessage)
  }

  return {
    isReady: () => opts.isReady ?? true,
    get installationId() {
      return opts.installationId ?? "install-A"
    },
    listConversations: async () => {
      counts.listConversations++
      if (opts.listConversationsThrows) throw new Error("boom")
      return conversations.map(getSdkConv)
    },
    messagesAfter: async (conv, sentNs) => {
      counts.messagesAfter++
      return readAfter(conv, sentNs)
    },
    getDmPeerAddresses: async (conv) => {
      const cid = (conv as any).id as string
      const fake = conversations.find((c) => c.id === cid)
      const peer = fake?.peerAddress === undefined ? "0xpeer" : fake.peerAddress
      return peer ? [peer] : []
    },
    messagesAfterLocal: async (conv, sentNs) => {
      counts.messagesAfterLocal++
      return readAfter(conv, sentNs)
    },
    syncAllConversations: async () => {
      counts.syncAllConversations++
      if (opts.syncAllConversationsThrows) throw new Error("syncAllConversations boom")
      const eligible = conversations.filter((c) => (c.consent ?? "allowed") !== "denied")
      const synced = eligible.filter((c) => c.messages.length > 0)
      return { numEligible: eligible.length, numSynced: synced.length }
    },
    findConversation: async (id: string) => {
      counts.findConversation++
      const fake = conversations.find((c) => c.id === id)
      return fake ? getSdkConv(fake) : undefined
    },
    subscribeAllMessages: async (onMessage, onClose) => {
      counts.subscribeAllMessages++
      streamCb = onMessage
      streamOnClose = onClose
      return () => {
        streamCb = null
        streamOnClose = undefined
      }
    },
    // ── test-only controls (not part of XmtpClientManagerLike) ──
    pushStreamMessage: (message: any) => streamCb?.(message),
    closeStream: () => {
      streamOnClose?.()
      streamCb = null
      streamOnClose = undefined
    },
    streamActive: () => streamCb !== null,
    counts,
  }
}

function toSdkConversation(fake: FakeConversation): any {
  return {
    id: fake.id,
    topic: `/xmtp/mls/1/g-${fake.id}/proto`,
    consentState: async () => fake.consent ?? "allowed",
  }
}

function toSdkMessage(m: FakeMessage): any {
  return {
    id: m.id,
    sentNs: m.sentNs,
    contentTypeId: m.contentTypeId,
    content: () => m.contentValue,
  }
}

const SAMPLE_ACCOUNT: CurrentAccountInfo = {
  tag: "self",
  l2Address: "0xself",
  rollupId: "0xrollup",
}

function buildDriver(opts: {
  xmtp: XmtpClientManagerLike
  requestReceiver?: RequestReceiverLike
  currentAccount?: () => Promise<CurrentAccountInfo | null>
  storage?: AccountDb
  requestBudgetPerCycle?: number
}) {
  return new XmtpInboxReceiverDriver({
    xmtp: opts.xmtp,
    requestReceiver: opts.requestReceiver,
    currentAccount: opts.currentAccount ?? (async () => SAMPLE_ACCOUNT),
    cursors: (opts.storage ?? new AccountDb()).cursors(),
    requestBudgetPerCycle: opts.requestBudgetPerCycle,
    logger: { log: () => {}, warn: () => {} },
  })
}

/** Payment-request message; `requestId` mirrors the message id so tests can key calls by it. */
function requestMsg(id: string, sentNs: number | bigint): FakeMessage {
  return {
    id,
    sentNs,
    contentTypeId: REQUEST_TYPE,
    contentValue: {
      kind: "request",
      requestId: id,
      requesterTag: "alice",
      amountAtomic: "1",
      token: `0x${"11".repeat(32)}`,
      decimals: 6,
      networkId: "aztec-dev",
    },
  }
}

function textMsg(id: string, sentNs: number): FakeMessage {
  return { id, sentNs, contentTypeId: TEXT_TYPE, contentValue: "hello" }
}

function legacyTransferMsg(id: string, sentNs: number): FakeMessage {
  return { id, sentNs, contentTypeId: LEGACY_TRANSFER_TYPE, contentValue: { token: "0xtoken" } }
}

function connectBackMsg(id: string, sentNs: number): FakeMessage {
  return { id, sentNs, contentTypeId: CONNECT_BACK_TYPE, contentValue: { version: 1, uuid: "u1" } }
}

type RequestReceiveInput = { content: any; senderXmtpAddresses: string[]; sentAt?: number }

/** Accepting request receiver; call log lives on the vi.fn mock. */
function acceptingRequestReceiver() {
  return {
    process: vi.fn(
      async (_input: RequestReceiveInput): Promise<RequestReceiveStatus> => ({
        status: "accepted",
        kind: "request",
      }),
    ),
  }
}

/** requestIds fed to an accepting receiver, in call order. */
function fedRequestIds(receiver: ReturnType<typeof acceptingRequestReceiver>): string[] {
  return receiver.process.mock.calls.map((c) => c[0].content.requestId)
}

describe("XmtpInboxReceiverDriver", () => {
  describe("pollNow", () => {
    it("runs a fresh cycle even when a cycle is already in flight (does not no-op)", async () => {
      let listCalls = 0
      let releaseFirst: () => void = () => {}
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      let processCalls = 0

      const conv: FakeConversation = { id: "convA", messages: [requestMsg("m1", 100)] }
      // Minimal hand-rolled manager: only the methods pollOnce's full sweep
      // touches. Cast through `unknown` (the streaming methods on the interface
      // aren't exercised here), matching the partial-fake pattern below.
      const xmtp = {
        isReady: () => true,
        get installationId() {
          return "install-A"
        },
        listConversations: async () => {
          listCalls += 1
          return [toSdkConversation(conv)]
        },
        messagesAfter: async (_c: any, sentNs: number) =>
          conv.messages.filter((m) => m.sentNs > sentNs).map(toSdkMessage),
        getDmPeerAddresses: async () => ["0xpeer"],
      } as unknown as XmtpClientManagerLike
      const requestReceiver: RequestReceiverLike = {
        process: async () => {
          processCalls += 1
          // Block the FIRST cycle inside process so it's still running when
          // pollNow is called.
          if (processCalls === 1) await firstGate
          return { status: "accepted", kind: "request" }
        },
      }
      const driver = buildDriver({ xmtp, requestReceiver })

      // Cycle 1 starts and blocks in process; currentRun is in flight.
      const p1 = driver.pollOnce()
      // pollNow must drain the in-flight cycle, then run a guaranteed fresh one.
      const pNow = driver.pollNow()
      releaseFirst()
      await Promise.all([p1, pNow])

      // Two cycles ran (cycle 1 + the fresh cycle pollNow forced). A plain
      // pollOnce would have coalesced into cycle 1 and left listCalls at 1.
      expect(listCalls).toBe(2)
    })
  })

  describe("happy path", () => {
    it("hands the receiver each request's send time in ms", async () => {
      const sentMs = 1_700_000_000_123
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", BigInt(sentMs) * 1_000_000n)] }],
      })
      const receiver = acceptingRequestReceiver()
      await buildDriver({ xmtp, requestReceiver: receiver }).pollOnce()
      expect(receiver.process.mock.calls[0][0]).toMatchObject({ sentAt: sentMs })
    })

    it("processes payment-request messages and advances cursors per conversation", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [requestMsg("m1", 100), requestMsg("m2", 200)],
          },
          {
            id: "convB",
            messages: [requestMsg("m3", 150)],
          },
        ],
      })
      const receiver = acceptingRequestReceiver()
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, requestReceiver: receiver, storage })

      await driver.pollOnce()

      expect(receiver.process).toHaveBeenCalledTimes(3)
      // Both conversations' cursors advanced.
      const stored = await saved(storage)
      expect(stored.cursors.convA).toBe(200)
      expect(stored.cursors.convB).toBe(150)
      expect(stored.installationId).toBe("install-A")
    })

    it("subsequent pollOnce with no new messages calls receiver zero times", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver })

      await driver.pollOnce()
      await driver.pollOnce()

      expect(receiver.process).toHaveBeenCalledTimes(1)
    })
  })

  describe("status handling", () => {
    it("keeps cursor unmoved on deferred and re-feeds the message next cycle", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [requestMsg("m1", 100), requestMsg("m2", 200)],
          },
        ],
      })
      const calls: string[] = []
      const requestReceiver: RequestReceiverLike = {
        process: async (input) => {
          calls.push(input.content.requestId)
          if (input.content.requestId === "m2") {
            return { status: "deferred", reason: "store-write-failure" }
          }
          return { status: "accepted", kind: "request" }
        },
      }
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, requestReceiver, storage })

      await driver.pollOnce()
      const after1 = await saved(storage)
      // Cursor stuck at m1.sentNs because m2 deferred.
      expect(after1.cursors.convA).toBe(100)

      await driver.pollOnce()
      // m2 fed again.
      expect(calls.filter((c) => c === "m2").length).toBe(2)
    })

    it("advances cursor on duplicate and ignored", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [requestMsg("m1", 100), requestMsg("m2", 200), requestMsg("m3", 300)],
          },
        ],
      })
      const requestReceiver: RequestReceiverLike = {
        process: async (input) => {
          if (input.content.requestId === "m1") return { status: "duplicate" }
          if (input.content.requestId === "m2")
            return { status: "ignored", reason: "no-matching-request" }
          return { status: "accepted", kind: "request" }
        },
      }
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, requestReceiver, storage })

      await driver.pollOnce()

      const stored = await saved(storage)
      expect(stored.cursors.convA).toBe(300)
    })

    it("treats per-message throw from receiver as deferred (cursor unmoved)", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [requestMsg("m1", 100), requestMsg("m2", 200)],
          },
        ],
      })
      const requestReceiver: RequestReceiverLike = {
        process: async (input) => {
          if (input.content.requestId === "m2") throw new Error("kaboom")
          return { status: "accepted", kind: "request" }
        },
      }
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, requestReceiver, storage })

      await driver.pollOnce()
      const stored = await saved(storage)
      expect(stored.cursors.convA).toBe(100)
    })

    it("logs a receiver that threw with the message it was for", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100), requestMsg("m2", 200)] }],
      })
      const requestReceiver: RequestReceiverLike = {
        process: async (input) => {
          if (input.content.requestId === "m2") throw new Error("kaboom")
          return { status: "accepted", kind: "request" }
        },
      }
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, requestReceiver, storage })

      await driver.pollOnce()

      expect((await saved(storage)).cursors.convA).toBe(100)
      expect(warn).toHaveBeenCalledWith(
        "[messaging.failed]",
        expect.objectContaining({ code: "messaging.failed", detail: "m2" }),
      )
      warn.mockRestore()
    })
  })

  describe("content type filtering", () => {
    it("advances cursor for unknown content (incl. connect-backs and the legacy transfer type) without any receiver call, but DOES dispatch requests", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [
              textMsg("t1", 100),
              legacyTransferMsg("x1", 120),
              connectBackMsg("cb1", 150),
              requestMsg("m3", 300),
            ],
          },
        ],
      })
      const receiver = acceptingRequestReceiver()
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, requestReceiver: receiver, storage })

      await driver.pollOnce()

      // Request receiver only saw the single payment-request message.
      expect(receiver.process).toHaveBeenCalledTimes(1)
      expect(fedRequestIds(receiver)).toEqual(["m3"])
      const stored = await saved(storage)
      expect(stored.cursors.convA).toBe(300)
    })

    it("payment-request with no requestReceiver wired is skipped like unknown content", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      })
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, storage })

      await driver.pollOnce()

      const stored = await saved(storage)
      expect(stored.cursors.convA).toBe(100)
    })
  })

  describe("request budget", () => {
    it("honors the per-cycle request budget (exhaustion holds + resumes)", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [requestMsg("r1", 100), requestMsg("r2", 200), requestMsg("r3", 300)],
          },
        ],
      })
      const receiver = acceptingRequestReceiver()
      const storage = new AccountDb()
      const driver = buildDriver({
        xmtp,
        requestReceiver: receiver,
        storage,
        requestBudgetPerCycle: 2,
      })

      await driver.pollOnce()
      expect(receiver.process).toHaveBeenCalledTimes(2)
      let stored = await saved(storage)
      expect(stored.cursors.convA).toBe(200)
      expect(stored.resumeConversationId).toBe("convA")

      await driver.pollOnce()
      expect(receiver.process).toHaveBeenCalledTimes(3)
      stored = await saved(storage)
      expect(stored.cursors.convA).toBe(300)
      expect(stored.resumeConversationId).toBeUndefined()
    })
  })

  describe("consent filtering", () => {
    it("skips denied conversations entirely", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          { id: "convA", messages: [requestMsg("m1", 100)], consent: "denied" },
          { id: "convB", messages: [requestMsg("m2", 200)], consent: "allowed" },
        ],
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver })

      await driver.pollOnce()

      expect(receiver.process).toHaveBeenCalledTimes(1)
      expect(fedRequestIds(receiver)).toEqual(["m2"])
    })

    it("treats consentState throw as unknown (eligible)", async () => {
      const xmtp = {
        isReady: () => true,
        get installationId() {
          return "install-A"
        },
        listConversations: async () => [
          {
            id: "convA",
            consentState: async () => {
              throw new Error("consent boom")
            },
          } as any,
        ],
        messagesAfter: async () => [toSdkMessage(requestMsg("m1", 100))],
        getDmPeerAddresses: async () => ["0xpeer"],
      } as unknown as XmtpClientManagerLike
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver })

      await driver.pollOnce()

      expect(receiver.process).toHaveBeenCalledTimes(1)
    })
  })

  describe("installationId binding", () => {
    it("resets cursor map on installationId mismatch", async () => {
      // An older build's map, under a different installationId.
      const storage = new AccountDb({
        [LEGACY_XMTP_CURSORS_KEY]: JSON.stringify({
          installationId: "install-OLD",
          cursors: { convA: 999 },
        }),
      })

      const xmtp = buildFakeXmtp({
        installationId: "install-NEW",
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver, storage })

      await driver.pollOnce()

      // The reset clears the stale 999, so m1 (sentNs=100) is reprocessed.
      expect(receiver.process).toHaveBeenCalledTimes(1)
      const stored = await saved(storage)
      expect(stored.installationId).toBe("install-NEW")
      expect(stored.cursors.convA).toBe(100)
    })
  })

  describe("history replay", () => {
    it("reads every conversation again on its next cycle only, under the request budget", async () => {
      const convA: FakeConversation = { id: "convA", messages: [requestMsg("r3", 300)] }
      const xmtp = buildFakeXmtp({ conversations: [convA] })
      const receiver = acceptingRequestReceiver()
      const storage = new AccountDb()
      const driver = buildDriver({
        xmtp,
        requestReceiver: receiver,
        storage,
        requestBudgetPerCycle: 2,
      })
      await driver.pollOnce()
      // History imported below the cursor.
      convA.messages.unshift(requestMsg("r1", 100), requestMsg("r2", 200))
      await driver.pollOnce()
      expect(fedRequestIds(receiver)).toEqual(["r3"])

      driver.requestHistoryReplay()
      await driver.pollOnce()
      expect(fedRequestIds(receiver)).toEqual(["r3", "r1", "r2"])
      expect(await saved(storage)).toMatchObject({
        installationId: "install-A",
        cursors: { convA: 200 },
        resumeConversationId: "convA",
      })

      await driver.pollOnce()
      await driver.pollOnce()
      expect(fedRequestIds(receiver)).toEqual(["r3", "r1", "r2", "r3"])
      expect((await saved(storage)).cursors.convA).toBe(300)
    })
  })

  describe("carried cursors", () => {
    it("resumes from an older build's cursor, so nothing replays", async () => {
      const storage = new AccountDb({
        [LEGACY_XMTP_CURSORS_KEY]: JSON.stringify({
          installationId: "install-A",
          cursors: { convA: 100 },
        }),
      })
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100), requestMsg("m2", 200)] }],
      })
      const receiver = acceptingRequestReceiver()
      await buildDriver({ xmtp, requestReceiver: receiver, storage }).pollOnce()

      expect(fedRequestIds(receiver)).toEqual(["m2"])
      expect((await saved(storage)).cursors.convA).toBe(200)
    })

    it("reads nothing while the older build's cursors do not parse", async () => {
      const storage = new AccountDb({ [LEGACY_XMTP_CURSORS_KEY]: "{not-json" })
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver, storage })
      await driver.pollOnce()
      await driver.probeOnce()

      expect(receiver.process).not.toHaveBeenCalled()
      expect(storage.entries.get(LEGACY_XMTP_CURSORS_KEY)).toBe("{not-json")
    })
  })

  describe("error paths", () => {
    it("loads the saved cursors once, and syncs and reads nothing on any run its Tasks make, when that load fails", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      })
      const receiver = acceptingRequestReceiver()
      const load = vi.fn(() => Promise.reject(new Error("cursors unreadable")))
      const driver = new XmtpInboxReceiverDriver({
        xmtp,
        requestReceiver: receiver,
        currentAccount: async () => SAMPLE_ACCOUNT,
        cursors: { load, save: async () => {} },
        logger: { log: () => {}, warn: () => {} },
      })

      expect(await driver.loadCursors()).toBe(false)
      await driver.pollNow()
      await driver.probeOnce()
      await driver.pollOnce()

      expect(await driver.loadCursors()).toBe(false)
      expect(load).toHaveBeenCalledOnce()
      expect(xmtp.counts.syncAllConversations).toBe(0)
      expect(receiver.process).not.toHaveBeenCalled()
      vi.restoreAllMocks()
    })

    it("currentAccount null defers the whole cycle", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({
        xmtp,
        requestReceiver: receiver,
        currentAccount: async () => null,
      })

      await driver.pollOnce()

      expect(receiver.process).not.toHaveBeenCalled()
    })

    it("xmtp not ready defers the whole cycle", async () => {
      const xmtp = buildFakeXmtp({
        isReady: false,
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver })

      await driver.pollOnce()

      expect(receiver.process).not.toHaveBeenCalled()
    })

    it("messagesAfter throw on one conversation leaves its cursor unmoved and continues", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          { id: "convA", messages: [requestMsg("m1", 100)] },
          { id: "convB", messages: [requestMsg("m2", 200)] },
        ],
        messagesAfterThrowsFor: new Set(["convA"]),
      })
      const receiver = acceptingRequestReceiver()
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, requestReceiver: receiver, storage })

      await driver.pollOnce()

      expect(receiver.process).toHaveBeenCalledTimes(1)
      const stored = await saved(storage)
      expect(stored.cursors.convA).toBeUndefined()
      expect(stored.cursors.convB).toBe(200)
    })

    it("logs a failed message read with the conversation it was for", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
        messagesAfterThrowsFor: new Set(["convA"]),
      })
      const storage = new AccountDb()
      const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver(), storage })

      await driver.pollOnce()

      expect((await saved(storage)).cursors.convA).toBeUndefined()
      expect(warn).toHaveBeenCalledWith(
        "[messaging.failed]",
        expect.objectContaining({ code: "messaging.failed", detail: "convA" }),
      )
      warn.mockRestore()
    })

    it("listConversations throw aborts the cycle silently", async () => {
      const xmtp = buildFakeXmtp({
        listConversationsThrows: true,
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver })

      await driver.pollOnce()

      expect(receiver.process).not.toHaveBeenCalled()
    })

    it("logs a run that threw with the run it was, and frees the driver", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({
        xmtp: buildFakeXmtp({
          conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
        }),
        requestReceiver: receiver,
        currentAccount: async () => {
          throw new Error("vault locked")
        },
      })

      await expect(driver.pollOnce()).resolves.toBeUndefined()

      expect(receiver.process).not.toHaveBeenCalled()
      expect((driver as any).running).toBe(false)
      expect(warn).toHaveBeenCalledWith(
        "[messaging.failed]",
        expect.objectContaining({ code: "messaging.failed", detail: "pollOnce" }),
      )
      warn.mockRestore()
    })
  })

  describe("ordering and dedup", () => {
    it("processes by ascending sentNs even if SDK returns reverse order", async () => {
      // Build the conversation with messages in REVERSE sentNs order in the
      // fake; the driver should sort by (sentNs, id) defensively.
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [requestMsg("m3", 300), requestMsg("m1", 100), requestMsg("m2", 200)],
          },
        ],
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver })

      await driver.pollOnce()

      expect(fedRequestIds(receiver)).toEqual(["m1", "m2", "m3"])
    })

    it("dedups identical (sentNs, id) within a cycle", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [
              requestMsg("m1", 100),
              requestMsg("m1", 100), // exact dup — same id+sentNs
              requestMsg("m2", 200),
            ],
          },
        ],
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver })

      await driver.pollOnce()

      expect(receiver.process).toHaveBeenCalledTimes(2)
    })
  })

  describe("lifecycle", () => {
    it("a sweep that hangs past its deadline lets go of the guard, so the next sweep runs", async () => {
      vi.useFakeTimers()
      try {
        const xmtp = buildFakeXmtp({
          conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
        })
        const list = xmtp.listConversations
        let hang = true
        xmtp.listConversations = () => (hang ? new Promise<never>(() => {}) : list())
        const receiver = acceptingRequestReceiver()
        const driver = buildDriver({ xmtp, requestReceiver: receiver })

        let released = false
        void driver.pollOnce().then(() => (released = true))
        await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)
        expect(released).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        expect(released).toBe(true)

        hang = false
        await driver.pollOnce()
        expect(receiver.process).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it("re-entrancy: if pollOnce is in flight, second pollOnce is a no-op", async () => {
      let resolveFirst!: () => void
      const blocker = new Promise<void>((r) => {
        resolveFirst = r
      })

      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      })
      const requestReceiver: RequestReceiverLike = {
        process: vi.fn(async () => {
          await blocker
          return { status: "accepted" as const, kind: "request" as const }
        }),
      }
      const driver = buildDriver({ xmtp, requestReceiver })

      const first = driver.pollOnce()
      // Kick off a second while first is mid-flight.
      const second = driver.pollOnce()

      // Resolve the first.
      resolveFirst()
      await Promise.all([first, second])

      // Receiver only called once because the second pollOnce exited early.
      expect(requestReceiver.process).toHaveBeenCalledTimes(1)
    })
  })
})

describe("streaming/probe fake surface (Unit 1)", () => {
  it("registers a stream callback and fires it on pushStreamMessage", async () => {
    const xmtp = buildFakeXmtp({ conversations: [{ id: "convA", messages: [] }] })
    const received: any[] = []
    const cancel = await xmtp.subscribeAllMessages((m) => received.push(m))

    expect(xmtp.streamActive()).toBe(true)
    xmtp.pushStreamMessage({ id: "m1", topic: "/xmtp/mls/1/g-convA/proto" })
    expect(received).toHaveLength(1)
    expect(received[0].id).toBe("m1")

    cancel()
    expect(xmtp.streamActive()).toBe(false)
    // After cancel, a push is a no-op (no registered callback).
    xmtp.pushStreamMessage({ id: "m2", topic: "/xmtp/mls/1/g-convA/proto" })
    expect(received).toHaveLength(1)
  })

  it("closeStream fires onClose and tears the subscription down", async () => {
    const xmtp = buildFakeXmtp({ conversations: [] })
    let closed = false
    await xmtp.subscribeAllMessages(
      () => {},
      () => {
        closed = true
      },
    )
    xmtp.closeStream()
    expect(closed).toBe(true)
    expect(xmtp.streamActive()).toBe(false)
  })

  it("syncAllConversations returns a {numEligible, numSynced} summary and is counted", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [
        { id: "a", messages: [requestMsg("m1", 100)] }, // eligible + unread
        { id: "b", messages: [] }, // eligible, no unread
        { id: "c", messages: [requestMsg("m2", 50)], consent: "denied" }, // excluded
      ],
    })
    const summary = await xmtp.syncAllConversations()
    expect(summary).toEqual({ numEligible: 2, numSynced: 1 })
    expect(xmtp.counts.syncAllConversations).toBe(1)
  })

  it("messagesAfterLocal reads after a cursor, counted separately from messagesAfter", async () => {
    const conv = { id: "a", messages: [requestMsg("m1", 100), requestMsg("m2", 200)] }
    const xmtp = buildFakeXmtp({ conversations: [conv] })
    const handle = await xmtp.findConversation("a")

    const local = await xmtp.messagesAfterLocal(handle!, 100)
    expect(local.map((m: any) => m.id)).toEqual(["m2"])
    expect(xmtp.counts.messagesAfterLocal).toBe(1)
    expect(xmtp.counts.messagesAfter).toBe(0)
  })

  it("findConversation returns identity-stable handles shared with listConversations", async () => {
    const xmtp = buildFakeXmtp({ conversations: [{ id: "a", messages: [] }] })
    const fromList = (await xmtp.listConversations())[0]
    const fromFind = await xmtp.findConversation("a")
    expect(fromFind).toBe(fromList) // same reference
    expect(await xmtp.findConversation("missing")).toBeUndefined()
  })
})

describe("dirty-signal drain (Unit 3)", () => {
  it("drains only the dirty conversations, not the whole consented set", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [
        { id: "convA", messages: [requestMsg("m1", 100)] },
        { id: "convB", messages: [requestMsg("m2", 150)] },
      ],
    })
    const receiver = acceptingRequestReceiver()
    const storage = new AccountDb()
    const driver = buildDriver({ xmtp, requestReceiver: receiver, storage })
    ;(driver as any).dirtyIds.add("convA")

    await (driver as any).drainDirty()

    expect(receiver.process).toHaveBeenCalledTimes(1)
    const stored = await saved(storage)
    expect(stored.cursors.convA).toBe(100)
    expect(stored.cursors.convB ?? 0).toBe(0) // convB never touched
    // Targeted drain resolves via findConversation — no full-sweep listConversations.
    expect(xmtp.counts.listConversations).toBe(0)
  })

  it("skips an unresolvable dirty id without throwing", async () => {
    const xmtp = buildFakeXmtp({ conversations: [{ id: "convA", messages: [] }] })
    const receiver = acceptingRequestReceiver()
    const driver = buildDriver({ xmtp, requestReceiver: receiver })
    ;(driver as any).dirtyIds.add("ghost")

    await expect((driver as any).drainDirty()).resolves.toBeUndefined()
    expect(receiver.process).not.toHaveBeenCalled()
  })

  it("logs a dirty id whose lookup threw with the id, and skips it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const xmtp = buildFakeXmtp({
      conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
    })
    xmtp.findConversation = async () => {
      throw new Error("db locked")
    }
    const receiver = acceptingRequestReceiver()
    const driver = buildDriver({ xmtp, requestReceiver: receiver })
    ;(driver as any).dirtyIds.add("convA")

    await expect((driver as any).drainDirty()).resolves.toBeUndefined()

    expect(receiver.process).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      "[messaging.failed]",
      expect.objectContaining({ code: "messaging.failed", detail: "convA" }),
    )
    warn.mockRestore()
  })

  it("drops a denied conversation at the drain-time consent re-check", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [{ id: "convA", messages: [requestMsg("m1", 100)], consent: "denied" }],
    })
    const receiver = acceptingRequestReceiver()
    const driver = buildDriver({ xmtp, requestReceiver: receiver })
    ;(driver as any).dirtyIds.add("convA")

    await (driver as any).drainDirty()
    expect(receiver.process).not.toHaveBeenCalled()
  })

  it("drains allowed-consent before unknown under budget pressure", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [
        { id: "convU", messages: [requestMsg("mu", 100)], consent: "unknown" },
        { id: "convA", messages: [requestMsg("ma", 100)], consent: "allowed" },
      ],
    })
    const receiver = acceptingRequestReceiver()
    const storage = new AccountDb()
    const driver = buildDriver({
      xmtp,
      requestReceiver: receiver,
      storage,
      requestBudgetPerCycle: 1,
    })
    ;(driver as any).dirtyIds.add("convU")
    ;(driver as any).dirtyIds.add("convA")

    await (driver as any).drainDirty()

    // The single budget slot went to the ALLOWED conversation; the unknown one
    // was re-queued.
    expect(receiver.process).toHaveBeenCalledTimes(1)
    const stored = await saved(storage)
    expect(stored.cursors.convA).toBe(100)
    expect(stored.cursors.convU ?? 0).toBe(0)
    expect((driver as any).dirtyIds.has("convU")).toBe(true)
  })

  it("caps a drain at the per-drain batch limit and re-queues the overflow", async () => {
    const convs = Array.from({ length: 25 }, (_, i) => ({
      id: `c${i}`,
      messages: [requestMsg(`m${i}`, 100)],
    }))
    const xmtp = buildFakeXmtp({ conversations: convs })
    const receiver = acceptingRequestReceiver()
    // Budget = batch cap so the trailing re-drain finds an exhausted budget and
    // just re-queues (deterministic 20 processed).
    const driver = buildDriver({ xmtp, requestReceiver: receiver, requestBudgetPerCycle: 20 })
    for (const c of convs) (driver as any).dirtyIds.add(c.id)

    await (driver as any).drainDirty()
    await new Promise((r) => setTimeout(r, 0)) // let any trailing drain settle

    // Cap = 20: only 20 synced this drain; the 5 overflow stay dirty.
    expect(receiver.process).toHaveBeenCalledTimes(20)
    expect((driver as any).dirtyIds.size).toBe(5)
  })

  it("a markDirty burst reads each marked conversation once", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [
        { id: "a", messages: [requestMsg("ma", 100)] },
        { id: "b", messages: [requestMsg("mb", 100)] },
      ],
    })
    const receiver = acceptingRequestReceiver()
    const driver = buildDriver({ xmtp, requestReceiver: receiver })

    driver.markDirty("a")
    driver.markDirty("a") // a duplicate while the first drain runs
    driver.markDirty("b")

    await vi.waitFor(() => expect(receiver.process).toHaveBeenCalledTimes(2))
    expect(xmtp.counts.messagesAfter).toBe(2)
  })

  it("re-runs once after an in-flight drain when a mark arrives mid-drain (trailing edge)", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [
        { id: "convA", messages: [requestMsg("ma", 100)] },
        { id: "convB", messages: [requestMsg("mb", 100)] },
      ],
    })
    // First process signals it has started, then blocks on `gate` so a mark can
    // be injected after the first drain's snapshot but before it finishes.
    let openGate!: () => void
    const gate = new Promise<void>((r) => (openGate = r))
    let signalStarted!: () => void
    const started = new Promise<void>((r) => (signalStarted = r))
    let calls = 0
    const requestReceiver: RequestReceiverLike = {
      process: vi.fn(async () => {
        calls += 1
        if (calls === 1) {
          signalStarted()
          await gate
        }
        return { status: "accepted" as const, kind: "request" as const }
      }),
    }
    const driver = buildDriver({ xmtp, requestReceiver })
    ;(driver as any).dirtyIds.add("convA")

    const first = (driver as any).drainDirty() // starts; blocks inside process(convA)
    await started // snapshot of {convA} is done

    // A mark arrives mid-drain -> deferred via the trailing-edge flag.
    ;(driver as any).dirtyIds.add("convB")
    ;(driver as any).drainDirty()
    expect((driver as any).pendingDrain).toBe(true)

    openGate()
    await first
    await new Promise((r) => setTimeout(r, 0)) // let the trailing drain settle

    expect(requestReceiver.process).toHaveBeenCalledTimes(2) // convA then convB
  })
})

describe("tiered backstop probe (Unit 5)", () => {
  it("syncs once and reads locally — no per-conversation network sync", async () => {
    const convs = Array.from({ length: 5 }, (_, i) => ({
      id: `c${i}`,
      messages: [requestMsg(`m${i}`, 100)],
    }))
    const xmtp = buildFakeXmtp({ conversations: convs })
    const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver() })

    await driver.probeOnce()

    // One batched network sync; conversations read from the LOCAL DB (no
    // per-conversation messagesAfter network sync).
    expect(xmtp.counts.syncAllConversations).toBe(1)
    expect(xmtp.counts.messagesAfter).toBe(0)
    expect(xmtp.counts.messagesAfterLocal).toBe(5)
  })

  it("keeps network-call count flat in conversation count when idle", async () => {
    const network: number[] = []
    for (const n of [1, 50, 200]) {
      const xmtp = buildFakeXmtp({
        conversations: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, messages: [] })),
      })
      const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver() })
      await driver.probeOnce()
      // Count the FULL per-tick network surface: syncAllConversations (1) +
      // listConversations (1, the local sweep's enumerate) + per-conversation
      // network syncs (0 — the sweep reads messagesAfterLocal). Summing all three
      // is what makes this a real O(1) guard: a regression that reintroduced a
      // per-conversation network sync (messagesAfter) would push the total to N.
      expect(xmtp.counts.messagesAfter).toBe(0)
      network.push(
        xmtp.counts.syncAllConversations +
          xmtp.counts.listConversations +
          xmtp.counts.messagesAfter,
      )
    }
    expect(network).toEqual([2, 2, 2])
  })

  it("ingests a new message via the probe and advances the cursor", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
    })
    const receiver = acceptingRequestReceiver()
    const storage = new AccountDb()
    const driver = buildDriver({ xmtp, requestReceiver: receiver, storage })

    await driver.probeOnce()

    expect(receiver.process).toHaveBeenCalledTimes(1)
    const stored = await saved(storage)
    expect(stored.cursors.convA).toBe(100)
  })

  it("tolerates a syncAllConversations failure and still runs the local sweep", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
      syncAllConversationsThrows: true,
    })
    const receiver = acceptingRequestReceiver()
    const driver = buildDriver({ xmtp, requestReceiver: receiver })

    await expect(driver.probeOnce()).resolves.toBeUndefined()
    expect(receiver.process).toHaveBeenCalledTimes(1) // local sweep still ran
  })
})

describe("characterization (U3 hoist)", () => {
  it("cursor map round-trips through storage across driver instances (no re-feed)", async () => {
    const storage = new AccountDb()
    const conversations = [{ id: "convA", messages: [requestMsg("m1", 100)] }]

    const receiver1 = acceptingRequestReceiver()
    const driver1 = buildDriver({
      xmtp: buildFakeXmtp({ conversations }),
      requestReceiver: receiver1,
      storage,
    })
    await driver1.pollOnce()
    expect(receiver1.process).toHaveBeenCalledTimes(1)

    // Fresh driver instance, same storage: the persisted cursor must prevent a re-feed.
    const receiver2 = acceptingRequestReceiver()
    const driver2 = buildDriver({
      xmtp: buildFakeXmtp({ conversations }),
      requestReceiver: receiver2,
      storage,
    })
    await driver2.pollOnce()
    expect(receiver2.process).not.toHaveBeenCalled()

    const stored = await saved(storage)
    expect(stored.cursors.convA).toBe(100)
  })

  it("large ns cursor values (>2^53-scale, double-representable) survive persistence without precision loss", async () => {
    // Realistic XMTP sentNs (~1.7e18) exceed MAX_SAFE_INTEGER. 2^60 and 2^60+256
    // are exactly representable doubles, so they must round-trip storage exactly.
    const NS1 = 2 ** 60
    const NS2 = 2 ** 60 + 256
    const storage = new AccountDb()
    const conversations = [{ id: "convA", messages: [requestMsg("m1", NS1)] }]

    const receiver1 = acceptingRequestReceiver()
    const driver1 = buildDriver({
      xmtp: buildFakeXmtp({ conversations }),
      requestReceiver: receiver1,
      storage,
    })
    await driver1.pollOnce()
    expect(receiver1.process).toHaveBeenCalledTimes(1)
    const stored = await saved(storage)
    expect(BigInt(stored.cursors.convA)).toBe(BigInt(NS1))

    // Reload from storage: m1 must NOT be re-fed; a strictly-newer m2 must be.
    conversations[0].messages.push(requestMsg("m2", NS2))
    const receiver2 = acceptingRequestReceiver()
    const driver2 = buildDriver({
      xmtp: buildFakeXmtp({ conversations }),
      requestReceiver: receiver2,
      storage,
    })
    await driver2.pollOnce()
    expect(receiver2.process).toHaveBeenCalledTimes(1)
    expect(fedRequestIds(receiver2)).toEqual(["m2"])
    const stored2 = await saved(storage)
    expect(BigInt(stored2.cursors.convA)).toBe(BigInt(NS2))
  })

  it("true-bigint ns cursors (not double-representable) survive persistence without precision loss", async () => {
    // Browser-sdk timestamps are bigint; 2^60+1 / 2^60+2 have no exact double,
    // so any number round-trip would collapse them onto 2^60.
    const NS1 = 2n ** 60n + 1n
    const NS2 = 2n ** 60n + 2n
    const storage = new AccountDb()
    const conversations = [{ id: "convA", messages: [requestMsg("m1", NS1)] }]

    const receiver1 = acceptingRequestReceiver()
    const driver1 = buildDriver({
      xmtp: buildFakeXmtp({ conversations }),
      requestReceiver: receiver1,
      storage,
    })
    await driver1.pollOnce()
    expect(receiver1.process).toHaveBeenCalledTimes(1)
    const stored = await saved(storage)
    expect(BigInt(stored.cursors.convA)).toBe(NS1)

    // Reload: m1 (== cursor) must not re-feed; m2 (cursor + 1) must.
    conversations[0].messages.push(requestMsg("m2", NS2))
    const receiver2 = acceptingRequestReceiver()
    const driver2 = buildDriver({
      xmtp: buildFakeXmtp({ conversations }),
      requestReceiver: receiver2,
      storage,
    })
    await driver2.pollOnce()
    expect(receiver2.process).toHaveBeenCalledTimes(1)
    expect(fedRequestIds(receiver2)).toEqual(["m2"])
    const stored2 = await saved(storage)
    expect(BigInt(stored2.cursors.convA)).toBe(NS2)
  })

  it("full sweep admits allowed and unknown consent, and only those", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [
        { id: "convAllowed", messages: [requestMsg("ma", 100)], consent: "allowed" },
        { id: "convUnknown", messages: [requestMsg("mu", 100)], consent: "unknown" },
        { id: "convDenied", messages: [requestMsg("md", 100)], consent: "denied" },
      ],
    })
    const receiver = acceptingRequestReceiver()
    const driver = buildDriver({ xmtp, requestReceiver: receiver })

    await driver.pollOnce()

    expect(fedRequestIds(receiver).sort()).toEqual(["ma", "mu"])
  })

  it("stream fast-path feeds the receiver end to end (message -> dirty -> drain)", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
    })
    const receiver = acceptingRequestReceiver()
    const driver = buildDriver({ xmtp, requestReceiver: receiver })
    const held = new AbortController()

    const streaming = driver.stream(held.signal)
    await vi.waitFor(() => expect(xmtp.streamActive()).toBe(true))
    xmtp.pushStreamMessage({ id: "sm", topic: "/xmtp/mls/1/g-convA/proto" })

    await vi.waitFor(() => expect(receiver.process).toHaveBeenCalledTimes(1))
    held.abort()
    await streaming
  })
})

describe("stream fast-path (Unit 4)", () => {
  it("drains only the conversation a streamed message's topic names, and an abort cancels the subscription", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [
        { id: "convA", messages: [requestMsg("m1", 100)] },
        { id: "convB", messages: [requestMsg("m2", 100)] },
      ],
    })
    const receiver = acceptingRequestReceiver()
    const driver = buildDriver({ xmtp, requestReceiver: receiver })
    const held = new AbortController()

    const streaming = driver.stream(held.signal)
    await vi.waitFor(() => expect(xmtp.streamActive()).toBe(true))

    // toSdkConversation builds topic `/xmtp/mls/1/g-<id>/proto`.
    xmtp.pushStreamMessage({ id: "sm", topic: "/xmtp/mls/1/g-convA/proto" })
    await vi.waitFor(() => expect(fedRequestIds(receiver)).toEqual(["m1"]))

    held.abort()
    await streaming
    expect(xmtp.streamActive()).toBe(false)
  })

  it("settles once the stream closes, so the Task that holds it opens another", async () => {
    const xmtp = buildFakeXmtp({ conversations: [] })
    const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver() })

    const streaming = driver.stream(new AbortController().signal)
    await vi.waitFor(() => expect(xmtp.streamActive()).toBe(true))
    xmtp.closeStream()

    await expect(streaming).resolves.toBeUndefined()
  })

  it("rejects when the stream fails to open", async () => {
    const xmtp = buildFakeXmtp({ conversations: [] })
    const offline = new Error("offline")
    xmtp.subscribeAllMessages = async () => {
      throw offline
    }
    const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver() })

    await expect(driver.stream(new AbortController().signal)).rejects.toMatchObject({
      code: "messaging.failed",
      detail: "stream",
      cause: offline,
    })
  })

  it("drops a streamed message with an unresolved topic without throwing", async () => {
    const xmtp = buildFakeXmtp({ conversations: [{ id: "convA", messages: [] }] })
    const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver() })
    const held = new AbortController()

    const streaming = driver.stream(held.signal)
    await vi.waitFor(() => expect(xmtp.streamActive()).toBe(true))
    xmtp.pushStreamMessage({ id: "x", topic: "/xmtp/mls/1/g-ghost/proto" })
    await new Promise((r) => setTimeout(r, 0)) // let the async miss-refresh settle

    expect((driver as any).dirtyIds.size).toBe(0)
    held.abort()
    await streaming
  })

  it("an abort while the stream opens cancels the subscription once it opens", async () => {
    const xmtp = buildFakeXmtp({ conversations: [{ id: "convA", messages: [] }] })
    const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver() })
    const held = new AbortController()

    // Abort before the async subscribeAllMessages resolves: the stream must cancel the
    // subscription it then opens instead of holding one nobody wants.
    const streaming = driver.stream(held.signal)
    held.abort()
    await streaming

    expect(xmtp.counts.subscribeAllMessages).toBe(1)
    expect(xmtp.streamActive()).toBe(false)
  })
})

describe("payment-request dispatch", () => {
  it("passes the authenticated DM peer address to the request receiver", async () => {
    const xmtp = buildFakeXmtp({
      conversations: [
        {
          id: "convA",
          peerAddress: "0xAuthedPeer",
          messages: [requestMsg("r1", 100)],
        },
      ],
    })
    const calls: Array<{ senderXmtpAddresses: string[] }> = []
    const driver = buildDriver({
      xmtp,
      requestReceiver: {
        process: async (input) => {
          calls.push({ senderXmtpAddresses: input.senderXmtpAddresses })
          return { status: "accepted", kind: "request" }
        },
      },
    })

    await driver.pollOnce()

    expect(calls).toEqual([{ senderXmtpAddresses: ["0xAuthedPeer"] }])
  })

  it("holds a request whose sender can't be read, and delivers it on a later cycle", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const xmtp = buildFakeXmtp({
      conversations: [{ id: "convA", peerAddress: "0xpeer", messages: [requestMsg("r1", 100)] }],
    })
    const readPeers = xmtp.getDmPeerAddresses
    xmtp.getDmPeerAddresses = vi.fn(readPeers).mockRejectedValueOnce(new Error("offline"))
    // The binding gate: a request with no sender to bind is ignored, never re-presented.
    const accepted: string[] = []
    const requestReceiver: RequestReceiverLike = {
      process: async (input) => {
        if (input.senderXmtpAddresses.length === 0)
          return { status: "ignored", reason: "sender-binding-mismatch" }
        accepted.push(input.content.requestId)
        return { status: "accepted", kind: "request" }
      },
    }
    const storage = new AccountDb()
    const driver = buildDriver({ xmtp, requestReceiver, storage })

    await driver.pollOnce()
    expect(accepted).toEqual([])
    expect((await saved(storage)).cursors.convA ?? 0).toBe(0)
    expect(warn).toHaveBeenCalledWith(
      "[messaging.failed]",
      expect.objectContaining({ code: "messaging.failed", detail: "r1" }),
    )

    await driver.pollOnce()
    expect(accepted).toEqual(["r1"])
    expect((await saved(storage)).cursors.convA).toBe(100)
    warn.mockRestore()
  })

  it("skips kind-less content (old-client kind the schema dropped) and advances the cursor", async () => {
    // The XMTP SDK swallows codec schema errors and returns undefined content — e.g. an
    // old-version peer's `request-fulfilled` message after the kind was removed from the union.
    const xmtp = buildFakeXmtp({
      conversations: [
        {
          id: "convA",
          peerAddress: "0xOldPeer",
          messages: [
            { id: "r1", sentNs: 100, contentTypeId: REQUEST_TYPE, contentValue: undefined },
          ],
        },
      ],
    })
    let processed = 0
    const warns: string[] = []
    const driver = new XmtpInboxReceiverDriver({
      xmtp,
      receiver: { processMessage: async () => ({ status: "duplicate", txHash: "0x" }) },
      requestReceiver: {
        process: async () => {
          processed++
          return { status: "accepted", kind: "request" }
        },
      },
      currentAccount: async () => SAMPLE_ACCOUNT,
      cursors: new AccountDb().cursors(),
      logger: {
        log: () => {},
        warn: (...args: unknown[]) => warns.push(args.map(String).join(" ")),
      },
    })

    await driver.pollOnce()
    await driver.pollOnce()

    // Never dispatched, and skipped exactly once — the second poll read past the advanced
    // cursor instead of re-hitting the message (not wedged).
    expect(processed).toBe(0)
    expect(warns.filter((w) => w.includes("undecodable payment-request content")).length).toBe(1)
  })

  it("skips a payment request whose content throws, logging its message id, and advances the cursor", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const xmtp = buildFakeXmtp({ conversations: [{ id: "convA", messages: [] }] })
    xmtp.messagesAfter = async () => [
      {
        id: "r1",
        sentNs: 100,
        contentTypeId: REQUEST_TYPE,
        content: () => {
          throw new Error("bad payload")
        },
      },
    ]
    const receiver = acceptingRequestReceiver()
    const storage = new AccountDb()
    const driver = buildDriver({ xmtp, requestReceiver: receiver, storage })

    await driver.pollOnce()

    expect(receiver.process).not.toHaveBeenCalled()
    expect((await saved(storage)).cursors.convA).toBe(100)
    expect(warn).toHaveBeenCalledWith(
      "[messaging.failed]",
      expect.objectContaining({ code: "messaging.failed", detail: "r1" }),
    )
    warn.mockRestore()
  })
})
