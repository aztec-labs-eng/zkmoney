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
const LEGACY_TRANSFER_TYPE = "obsidion.xyz/aztec-send-transfer:2.0"

class AccountDb {
  readonly entries: Map<string, string>
  constructor(seed: Record<string, string> = {}) {
    this.entries = new Map(Object.entries(seed))
  }
  cursors() {
    return createXmtpCursors({ db: openDatabase(memoryBackend(this.entries)) })
  }
}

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
  peerAddress?: string | null
}

interface FakeXmtpControls {
  pushStreamMessage(message: any): void
  closeStream(): void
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
          if (processCalls === 1) await firstGate
          return { status: "accepted", kind: "request" }
        },
      }
      const driver = buildDriver({ xmtp, requestReceiver })

      const p1 = driver.pollOnce()
      const pNow = driver.pollNow()
      releaseFirst()
      await Promise.all([p1, pNow])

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
      expect(after1.cursors.convA).toBe(100)

      await driver.pollOnce()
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

    it("listConversations throw aborts the cycle silently", async () => {
      const xmtp = buildFakeXmtp({
        listConversationsThrows: true,
      })
      const receiver = acceptingRequestReceiver()
      const driver = buildDriver({ xmtp, requestReceiver: receiver })

      await driver.pollOnce()

      expect(receiver.process).not.toHaveBeenCalled()
    })

    it("settles a run that threw, and frees the driver for the next run", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
      const receiver = acceptingRequestReceiver()
      let locked = true
      const driver = buildDriver({
        xmtp: buildFakeXmtp({
          conversations: [{ id: "convA", messages: [requestMsg("m1", 100)] }],
        }),
        requestReceiver: receiver,
        currentAccount: async () => {
          if (locked) throw new Error("vault locked")
          return SAMPLE_ACCOUNT
        },
      })

      await expect(driver.pollOnce()).resolves.toBeUndefined()
      expect(receiver.process).not.toHaveBeenCalled()

      locked = false
      await driver.pollOnce()
      expect(fedRequestIds(receiver)).toEqual(["m1"])
      warn.mockRestore()
    })
  })

  describe("ordering and dedup", () => {
    it("processes by ascending sentNs even if SDK returns reverse order", async () => {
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
            messages: [requestMsg("m1", 100), requestMsg("m1", 100), requestMsg("m2", 200)],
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
      const second = driver.pollOnce()

      resolveFirst()
      await Promise.all([first, second])

      expect(requestReceiver.process).toHaveBeenCalledTimes(1)
    })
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
    expect(stored.cursors.convB ?? 0).toBe(0)
    expect(xmtp.counts.listConversations).toBe(0)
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
    const driver = buildDriver({ xmtp, requestReceiver: receiver, requestBudgetPerCycle: 20 })
    for (const c of convs) (driver as any).dirtyIds.add(c.id)

    await (driver as any).drainDirty()
    await new Promise((r) => setTimeout(r, 0))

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
    driver.markDirty("a")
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

    const first = (driver as any).drainDirty()
    await started

    driver.markDirty("convB")

    openGate()
    await first
    await new Promise((r) => setTimeout(r, 0))

    expect(requestReceiver.process).toHaveBeenCalledTimes(2)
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
    expect(receiver.process).toHaveBeenCalledTimes(1)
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

  it("drops a streamed message with an unresolved topic without draining", async () => {
    const xmtp = buildFakeXmtp({ conversations: [{ id: "convA", messages: [] }] })
    const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver() })
    const held = new AbortController()

    const streaming = driver.stream(held.signal)
    await vi.waitFor(() => expect(xmtp.streamActive()).toBe(true))
    xmtp.pushStreamMessage({ id: "x", topic: "/xmtp/mls/1/g-ghost/proto" })
    await new Promise((r) => setTimeout(r, 0))

    expect(xmtp.counts.findConversation).toBe(0)
    held.abort()
    await streaming
  })

  it("an abort while the stream opens cancels the subscription once it opens", async () => {
    const xmtp = buildFakeXmtp({ conversations: [{ id: "convA", messages: [] }] })
    const driver = buildDriver({ xmtp, requestReceiver: acceptingRequestReceiver() })
    const held = new AbortController()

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
    const receiver = acceptingRequestReceiver()
    const storage = new AccountDb()
    await buildDriver({ xmtp, requestReceiver: receiver, storage }).pollOnce()

    expect(receiver.process).not.toHaveBeenCalled()
    expect((await saved(storage)).cursors.convA).toBe(100)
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
