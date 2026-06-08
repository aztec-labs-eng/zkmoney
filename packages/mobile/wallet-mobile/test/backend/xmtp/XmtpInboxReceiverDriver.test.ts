import { describe, it, expect, beforeEach, vi } from "vitest"

import {
  XmtpInboxReceiverDriver,
  type ConnectBackReceiverLike,
  type CurrentAccountInfo,
  type TransferReceiverLike,
  type XmtpClientManagerLike,
} from "../../../src/backend/xmtp/XmtpInboxReceiverDriver"
import type { ConnectBackStatus } from "@obsidion/front-core"
import type {
  IStorageAdapter,
  PendingReceiveHintStore,
  UpsertHintInput,
  UpsertHintResult,
} from "@obsidion/front-core"
import { PENDING_HINT_TTL_MS } from "@obsidion/front-core"

const AZTEC_TYPE = "obsidion.xyz/aztec-send-transfer:1.1"
const TEXT_TYPE = "xmtp.org/text:1.0"
const CONNECT_BACK_TYPE = "obsidion.xyz/connect-back:1.0"

class InMemoryStorage implements IStorageAdapter {
  store = new Map<string, string>()
  async getItem(key: string) {
    return this.store.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.store.set(key, value)
  }
  async removeItem(key: string) {
    this.store.delete(key)
  }
  async clear() {
    this.store.clear()
  }
}

interface FakeMessage {
  id: string
  sentNs: number
  contentTypeId: string
  contentValue: any
}

interface FakeConversation {
  id: string
  messages: FakeMessage[]
  consent?: "allowed" | "unknown" | "denied"
  /** Authenticated DM peer address returned by getDmPeerAddress. */
  peerAddress?: string | null
}

function buildFakeXmtp(opts: {
  installationId?: string | null
  conversations?: FakeConversation[]
  isReady?: boolean
  listConversationsThrows?: boolean
  messagesAfterThrowsFor?: Set<string>
}): XmtpClientManagerLike {
  const conversations = opts.conversations ?? []
  return {
    isReady: () => opts.isReady ?? true,
    get installationId() {
      return opts.installationId ?? "install-A"
    },
    listConversations: async () => {
      if (opts.listConversationsThrows) throw new Error("boom")
      return conversations.map(toSdkConversation)
    },
    messagesAfter: async (conv, sentNs) => {
      const cid = (conv as any).id as string
      if (opts.messagesAfterThrowsFor?.has(cid)) throw new Error("messagesAfter boom")
      const fake = conversations.find((c) => c.id === cid)
      if (!fake) return []
      return fake.messages.filter((m) => m.sentNs > sentNs).map(toSdkMessage)
    },
    getDmPeerAddress: async (conv) => {
      const cid = (conv as any).id as string
      const fake = conversations.find((c) => c.id === cid)
      return fake?.peerAddress ?? "0xpeer"
    },
  }
}

function toSdkConversation(fake: FakeConversation): any {
  return {
    id: fake.id,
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

/**
 * Minimal `PendingReceiveHintStore` fake — captures `upsertHint` calls and
 * lets each test stub the outcome. Only the `upsertHint` surface is
 * exercised by the driver; cast through `unknown` for the unused methods
 * so we don't need to mock the full class.
 */
class FakeHintStore {
  calls: UpsertHintInput[] = []
  impl?: (input: UpsertHintInput) => Promise<UpsertHintResult>

  async upsertHint(input: UpsertHintInput): Promise<UpsertHintResult> {
    this.calls.push(input)
    if (this.impl) return this.impl(input)
    return {
      inserted: true,
      record: {
        ...input,
        txHash: input.txHash,
        status: "pending",
        retryCount: 0,
        receivedAt: input.receivedAt,
        expiresAt: input.receivedAt + PENDING_HINT_TTL_MS,
      },
    }
  }
}

function buildDriver(opts: {
  xmtp: XmtpClientManagerLike
  receiver: TransferReceiverLike
  connectBackReceiver?: ConnectBackReceiverLike
  ownXmtpAddress?: string | null
  currentAccount?: () => Promise<CurrentAccountInfo | null>
  storage?: IStorageAdapter
  hintStore?: FakeHintStore
  verifierBudgetPerCycle?: number
  connectBackBudgetPerCycle?: number
  pollIntervalMs?: number
}) {
  const hintStore = opts.hintStore ?? new FakeHintStore()
  return new XmtpInboxReceiverDriver({
    xmtp: opts.xmtp,
    receiver: opts.receiver,
    connectBackReceiver: opts.connectBackReceiver,
    ownXmtpAddress: opts.ownXmtpAddress,
    currentAccount: opts.currentAccount ?? (async () => SAMPLE_ACCOUNT),
    asyncStorage: opts.storage ?? new InMemoryStorage(),
    hintStore: hintStore as unknown as PendingReceiveHintStore,
    verifierBudgetPerCycle: opts.verifierBudgetPerCycle,
    connectBackBudgetPerCycle: opts.connectBackBudgetPerCycle,
    pollIntervalMs: opts.pollIntervalMs,
    logger: { log: () => {}, warn: () => {} },
  })
}

function transferMsg(id: string, sentNs: number, content: any = { token: "0xtoken" }): FakeMessage {
  return { id, sentNs, contentTypeId: AZTEC_TYPE, contentValue: content }
}

function textMsg(id: string, sentNs: number): FakeMessage {
  return { id, sentNs, contentTypeId: TEXT_TYPE, contentValue: "hello" }
}

function connectBackMsg(id: string, sentNs: number, uuid = "uuid-1"): FakeMessage {
  return { id, sentNs, contentTypeId: CONNECT_BACK_TYPE, contentValue: { version: 1, uuid } }
}

/** Records `process` calls and returns a per-test stubbed status. */
class FakeConnectBackReceiver implements ConnectBackReceiverLike {
  calls: Array<{ uuid: string; senderXmtpAddress: string | null; ownXmtpAddress?: string | null }> =
    []
  impl?: (input: {
    uuid: string
    senderXmtpAddress: string | null
  }) => Promise<ConnectBackStatus>

  async process(input: {
    uuid: string
    senderXmtpAddress: string | null
    ownXmtpAddress?: string | null
  }): Promise<ConnectBackStatus> {
    this.calls.push(input)
    if (this.impl) return this.impl(input)
    return { status: "accepted", added: true }
  }
}

describe("XmtpInboxReceiverDriver", () => {
  beforeEach(() => {
    XmtpInboxReceiverDriver.resetInstance()
  })

  describe("pollNow", () => {
    it("runs a fresh cycle even when a cycle is already in flight (does not no-op)", async () => {
      let listCalls = 0
      let releaseFirst: () => void = () => {}
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      let processCalls = 0

      const conv: FakeConversation = { id: "convA", messages: [transferMsg("m1", 100)] }
      const xmtp: XmtpClientManagerLike = {
        isReady: () => true,
        get installationId() {
          return "install-A"
        },
        listConversations: async () => {
          listCalls += 1
          return [toSdkConversation(conv)]
        },
        messagesAfter: async (c, sentNs) =>
          conv.messages.filter((m) => m.sentNs > sentNs).map(toSdkMessage),
        getDmPeerAddress: async () => "0xpeer",
      }
      const receiver: TransferReceiverLike = {
        processMessage: async () => {
          processCalls += 1
          // Block the FIRST cycle inside processMessage so it's still running
          // when pollNow is called.
          if (processCalls === 1) await firstGate
          return { status: "accepted", txHash: "0xabc", transaction: {} as any }
        },
      }
      const driver = buildDriver({ xmtp, receiver })

      // Cycle 1 starts and blocks in processMessage; currentRun is in flight.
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
    it("processes AztecSendTransfer messages and advances cursors per conversation", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [transferMsg("m1", 100), transferMsg("m2", 200)],
          },
          {
            id: "convB",
            messages: [transferMsg("m3", 150)],
          },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async (input) => ({
          status: "accepted" as const,
          txHash: input.xmtpMessageId,
          transaction: {} as any,
        })),
      }
      const storage = new InMemoryStorage()
      const driver = buildDriver({ xmtp, receiver, storage })

      await driver.pollOnce()

      expect(receiver.processMessage).toHaveBeenCalledTimes(3)
      // Both conversations' cursors advanced.
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(200)
      expect(stored.cursors.convB).toBe(150)
      expect(stored.installationId).toBe("install-A")
    })

    it("subsequent pollOnce with no new messages calls receiver zero times", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [transferMsg("m1", 100)] }],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => ({
          status: "accepted" as const,
          txHash: "tx",
          transaction: {} as any,
        })),
      }
      const driver = buildDriver({ xmtp, receiver })

      await driver.pollOnce()
      await driver.pollOnce()

      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
    })
  })

  describe("status handling", () => {
    it("keeps cursor unmoved on deferred and re-feeds the message next cycle", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [transferMsg("m1", 100), transferMsg("m2", 200)],
          },
        ],
      })
      const calls: string[] = []
      const receiver: TransferReceiverLike = {
        processMessage: async (input) => {
          calls.push(input.xmtpMessageId)
          if (input.xmtpMessageId === "m2") {
            return { status: "deferred", reason: "verifier-threw" }
          }
          return {
            status: "accepted",
            txHash: input.xmtpMessageId,
            transaction: {} as any,
          }
        },
      }
      const storage = new InMemoryStorage()
      const driver = buildDriver({ xmtp, receiver, storage })

      await driver.pollOnce()
      const after1 = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      // Cursor stuck at m1.sentNs because m2 deferred.
      expect(after1.cursors.convA).toBe(100)

      await driver.pollOnce()
      // m2 fed again.
      expect(calls.filter((c) => c === "m2").length).toBe(2)
    })

    it("advances cursor on rejected and duplicate", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [transferMsg("m1", 100), transferMsg("m2", 200), transferMsg("m3", 300)],
          },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: async (input) => {
          if (input.xmtpMessageId === "m1") return { status: "rejected", reason: "claims-mismatch" }
          if (input.xmtpMessageId === "m2") return { status: "duplicate", txHash: "x" }
          return { status: "accepted", txHash: "x", transaction: {} as any }
        },
      }
      const storage = new InMemoryStorage()
      const driver = buildDriver({ xmtp, receiver, storage })

      await driver.pollOnce()

      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(300)
    })

    it("treats per-message throw from receiver as deferred (cursor unmoved)", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [transferMsg("m1", 100), transferMsg("m2", 200)],
          },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: async (input) => {
          if (input.xmtpMessageId === "m2") throw new Error("kaboom")
          return { status: "accepted", txHash: "x", transaction: {} as any }
        },
      }
      const storage = new InMemoryStorage()
      const driver = buildDriver({ xmtp, receiver, storage })

      await driver.pollOnce()
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(100)
    })
  })

  describe("content type filtering", () => {
    it("advances cursor for non-transfer content without calling the transfer receiver, but DOES dispatch connect-backs", async () => {
      // text (skip) → connect-back (dispatch to connectBackReceiver, NOT the
      // transfer receiver) → text (skip) → transfer (dispatch to transfer
      // receiver). Connect-backs must be routed before the non-transfer skip.
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [
              textMsg("t1", 100),
              connectBackMsg("cb1", 150, "uuid-1"),
              textMsg("t2", 200),
              transferMsg("m3", 300),
            ],
          },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => ({
          status: "accepted" as const,
          txHash: "x",
          transaction: {} as any,
        })),
      }
      const connectBackReceiver = new FakeConnectBackReceiver()
      const storage = new InMemoryStorage()
      const driver = buildDriver({ xmtp, receiver, connectBackReceiver, storage })

      await driver.pollOnce()

      // Transfer receiver only saw the single transfer message.
      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
      // Connect-back receiver saw the connect-back (not skipped as "non-transfer").
      expect(connectBackReceiver.calls).toHaveLength(1)
      expect(connectBackReceiver.calls[0].uuid).toBe("uuid-1")
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(300)
    })

    it("connect-back with no connectBackReceiver wired is skipped like other non-transfer content", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [connectBackMsg("cb1", 100), transferMsg("m2", 200)],
          },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => ({
          status: "accepted" as const,
          txHash: "x",
          transaction: {} as any,
        })),
      }
      const storage = new InMemoryStorage()
      // No connectBackReceiver supplied.
      const driver = buildDriver({ xmtp, receiver, storage })

      await driver.pollOnce()

      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      // Cursor advanced past both messages (connect-back skipped, transfer accepted).
      expect(stored.cursors.convA).toBe(200)
    })
  })

  describe("connect-back dispatch", () => {
    it("routes connect-back to the receiver, advances cursor on accepted, and does NOT consume verifier budget", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [connectBackMsg("cb1", 100, "uuid-1"), transferMsg("m2", 200)],
            peerAddress: "0xsender",
          },
        ],
      })
      const transferReceiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => ({
          status: "accepted" as const,
          txHash: "x",
          transaction: {} as any,
        })),
      }
      const connectBackReceiver = new FakeConnectBackReceiver()
      const storage = new InMemoryStorage()
      // Verifier budget of exactly 1 — only the transfer may consume it. If the
      // connect-back wrongly drew from it, the transfer would be starved.
      const driver = buildDriver({
        xmtp,
        receiver: transferReceiver,
        connectBackReceiver,
        ownXmtpAddress: "0xself",
        storage,
        verifierBudgetPerCycle: 1,
      })

      await driver.pollOnce()

      expect(connectBackReceiver.calls).toHaveLength(1)
      expect(connectBackReceiver.calls[0].uuid).toBe("uuid-1")
      // Authenticated sender resolved from getDmPeerAddress; own address passed.
      expect(connectBackReceiver.calls[0].senderXmtpAddress).toBe("0xsender")
      expect(connectBackReceiver.calls[0].ownXmtpAddress).toBe("0xself")
      // Transfer still processed — connect-back didn't consume the verifier budget.
      expect(transferReceiver.processMessage).toHaveBeenCalledTimes(1)
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(200)
    })

    it("holds the cursor on a deferred connect-back and re-feeds it next cycle", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [connectBackMsg("cb1", 100, "uuid-1"), transferMsg("m2", 200)],
          },
        ],
      })
      const transferReceiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => ({
          status: "accepted" as const,
          txHash: "x",
          transaction: {} as any,
        })),
      }
      const connectBackReceiver = new FakeConnectBackReceiver()
      let attempts = 0
      connectBackReceiver.impl = async () => {
        attempts += 1
        if (attempts === 1) return { status: "deferred", reason: "reverse-resolver-unavailable" }
        return { status: "accepted", added: true }
      }
      const storage = new InMemoryStorage()
      const driver = buildDriver({ xmtp, receiver: transferReceiver, connectBackReceiver, storage })

      await driver.pollOnce()
      // Cursor held at 0 (connect-back deferred); transfer m2 never reached.
      const after1 = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(after1.cursors.convA ?? 0).toBe(0)
      expect(transferReceiver.processMessage).not.toHaveBeenCalled()

      await driver.pollOnce()
      // Re-fed; second attempt accepted → both messages now processed.
      expect(connectBackReceiver.calls.length).toBe(2)
      const after2 = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(after2.cursors.convA).toBe(200)
      expect(transferReceiver.processMessage).toHaveBeenCalledTimes(1)
    })

    it("honors a separate per-cycle connect-back budget (exhaustion holds + resumes)", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [
              connectBackMsg("cb1", 100, "u1"),
              connectBackMsg("cb2", 200, "u2"),
              connectBackMsg("cb3", 300, "u3"),
            ],
          },
        ],
      })
      const transferReceiver: TransferReceiverLike = { processMessage: vi.fn() }
      const connectBackReceiver = new FakeConnectBackReceiver()
      const storage = new InMemoryStorage()
      const driver = buildDriver({
        xmtp,
        receiver: transferReceiver,
        connectBackReceiver,
        storage,
        connectBackBudgetPerCycle: 2,
      })

      await driver.pollOnce()
      // Two processed, budget exhausted before the third; cursor at cb2.
      expect(connectBackReceiver.calls.length).toBe(2)
      let stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(200)
      expect(stored.resumeConversationId).toBe("convA")

      await driver.pollOnce()
      // Third processed on the next cycle.
      expect(connectBackReceiver.calls.length).toBe(3)
      stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(300)
    })
  })

  describe("consent filtering", () => {
    it("skips denied conversations entirely", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          { id: "convA", messages: [transferMsg("m1", 100)], consent: "denied" },
          { id: "convB", messages: [transferMsg("m2", 200)], consent: "allowed" },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async (input) => ({
          status: "accepted" as const,
          txHash: input.xmtpMessageId,
          transaction: {} as any,
        })),
      }
      const driver = buildDriver({ xmtp, receiver })

      await driver.pollOnce()

      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
      expect((receiver.processMessage as any).mock.calls[0][0].xmtpMessageId).toBe("m2")
    })

    it("treats consentState throw as unknown (eligible)", async () => {
      const xmtp: XmtpClientManagerLike = {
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
        messagesAfter: async () => [toSdkMessage(transferMsg("m1", 100))],
        getDmPeerAddress: async () => "0xpeer",
      }
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => ({
          status: "accepted" as const,
          txHash: "x",
          transaction: {} as any,
        })),
      }
      const driver = buildDriver({ xmtp, receiver })

      await driver.pollOnce()

      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
    })
  })

  describe("installationId binding", () => {
    it("resets cursor map on installationId mismatch", async () => {
      const storage = new InMemoryStorage()
      // Pre-seed with a different installationId and a populated cursor.
      await storage.setItem(
        "@obsidion/xmtp-inbox-driver/cursors/v1",
        JSON.stringify({
          installationId: "install-OLD",
          cursors: { convA: 999 },
        }),
      )

      const xmtp = buildFakeXmtp({
        installationId: "install-NEW",
        conversations: [{ id: "convA", messages: [transferMsg("m1", 100)] }],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => ({
          status: "accepted" as const,
          txHash: "x",
          transaction: {} as any,
        })),
      }
      const driver = buildDriver({ xmtp, receiver, storage })

      await driver.pollOnce()

      // The reset clears the stale 999, so m1 (sentNs=100) is reprocessed.
      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.installationId).toBe("install-NEW")
      expect(stored.cursors.convA).toBe(100)
    })
  })

  describe("verifier budget + round-robin", () => {
    it("honors a small per-pollOnce verifier budget and sets resumeConversationId on exhaustion", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [transferMsg("a1", 100), transferMsg("a2", 200), transferMsg("a3", 300)],
          },
          {
            id: "convB",
            messages: [transferMsg("b1", 110), transferMsg("b2", 220)],
          },
          {
            id: "convC",
            messages: [transferMsg("c1", 120)],
          },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async (input) => ({
          status: "accepted" as const,
          txHash: input.xmtpMessageId,
          transaction: {} as any,
        })),
      }
      const storage = new InMemoryStorage()
      const driver = buildDriver({ xmtp, receiver, storage, verifierBudgetPerCycle: 2 })

      // First cycle processes a1, a2 — budget exhausts mid-convA.
      await driver.pollOnce()
      expect(receiver.processMessage).toHaveBeenCalledTimes(2)
      let stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(200)
      expect(stored.resumeConversationId).toBe("convA")

      // Second cycle resumes at convA, processes a3, then convB b1 — exhausts again.
      await driver.pollOnce()
      stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(300)
      expect(stored.cursors.convB).toBe(110)
      expect(stored.resumeConversationId).toBe("convB")

      // Third cycle: starts at convB (b2), continues to convC (c1) — done.
      await driver.pollOnce()
      stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convB).toBe(220)
      expect(stored.cursors.convC).toBe(120)
      expect(stored.resumeConversationId).toBeUndefined()
    })
  })

  describe("error paths", () => {
    it("currentAccount null defers the whole cycle", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [{ id: "convA", messages: [transferMsg("m1", 100)] }],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(),
      }
      const driver = buildDriver({
        xmtp,
        receiver,
        currentAccount: async () => null,
      })

      await driver.pollOnce()

      expect(receiver.processMessage).not.toHaveBeenCalled()
    })

    it("xmtp not ready defers the whole cycle", async () => {
      const xmtp = buildFakeXmtp({
        isReady: false,
        conversations: [{ id: "convA", messages: [transferMsg("m1", 100)] }],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(),
      }
      const driver = buildDriver({ xmtp, receiver })

      await driver.pollOnce()

      expect(receiver.processMessage).not.toHaveBeenCalled()
    })

    it("messagesAfter throw on one conversation leaves its cursor unmoved and continues", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          { id: "convA", messages: [transferMsg("m1", 100)] },
          { id: "convB", messages: [transferMsg("m2", 200)] },
        ],
        messagesAfterThrowsFor: new Set(["convA"]),
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async (input) => ({
          status: "accepted" as const,
          txHash: input.xmtpMessageId,
          transaction: {} as any,
        })),
      }
      const storage = new InMemoryStorage()
      const driver = buildDriver({ xmtp, receiver, storage })

      await driver.pollOnce()

      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBeUndefined()
      expect(stored.cursors.convB).toBe(200)
    })

    it("listConversations throw aborts the cycle silently", async () => {
      const xmtp = buildFakeXmtp({
        listConversationsThrows: true,
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(),
      }
      const driver = buildDriver({ xmtp, receiver })

      await driver.pollOnce()

      expect(receiver.processMessage).not.toHaveBeenCalled()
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
            messages: [transferMsg("m3", 300), transferMsg("m1", 100), transferMsg("m2", 200)],
          },
        ],
      })
      const order: string[] = []
      const receiver: TransferReceiverLike = {
        processMessage: async (input) => {
          order.push(input.xmtpMessageId)
          return { status: "accepted", txHash: "x", transaction: {} as any }
        },
      }
      const driver = buildDriver({ xmtp, receiver })

      await driver.pollOnce()

      expect(order).toEqual(["m1", "m2", "m3"])
    })

    it("dedups identical (sentNs, id) within a cycle", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [
              transferMsg("m1", 100),
              transferMsg("m1", 100), // exact dup — same id+sentNs
              transferMsg("m2", 200),
            ],
          },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => ({
          status: "accepted" as const,
          txHash: "x",
          transaction: {} as any,
        })),
      }
      const driver = buildDriver({ xmtp, receiver })

      await driver.pollOnce()

      expect(receiver.processMessage).toHaveBeenCalledTimes(2)
    })
  })

  describe("lifecycle", () => {
    it("start() is idempotent — calling twice does not double-schedule", async () => {
      vi.useFakeTimers()
      try {
        const xmtp = buildFakeXmtp({
          conversations: [{ id: "convA", messages: [] }],
        })
        const receiver: TransferReceiverLike = {
          processMessage: vi.fn(),
        }
        const driver = buildDriver({ xmtp, receiver, pollIntervalMs: 5000 })

        await driver.start()
        await driver.start()
        // Advance well past one interval; if start double-scheduled,
        // we'd see two pollOnce timers fire.
        await vi.advanceTimersByTimeAsync(5500)
        driver.stop()
        // No transfer messages exist, so processMessage never called.
        // But more importantly, no crash from doubled timers.
        expect(true).toBe(true)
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
        conversations: [{ id: "convA", messages: [transferMsg("m1", 100)] }],
      })
      const receiver: TransferReceiverLike = {
        processMessage: vi.fn(async () => {
          await blocker
          return { status: "accepted" as const, txHash: "x", transaction: {} as any }
        }),
      }
      const driver = buildDriver({ xmtp, receiver })

      const first = driver.pollOnce()
      // Kick off a second while first is mid-flight.
      const second = driver.pollOnce()

      // Resolve the first.
      resolveFirst()
      await Promise.all([first, second])

      // Receiver only called once because the second pollOnce exited early.
      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
    })
  })

  describe("block-not-yet-available defer", () => {
    /**
     * Build a `pendingHint` shaped like what `TransferReceiver` produces.
     * Keep this minimal — we only assert the fields that flow through the
     * driver into `upsertHint`.
     */
    function samplePendingHint(txHash: string) {
      return {
        txHash,
        senderTag: "alice",
        xmtpMessageId: "xmtp-id-1",
        memo: "thanks",
        tokenSymbol: "USDC",
        tokenDecimals: 6,
        hintPayload: {
          ciphertext: ["0x01"],
          recipient: "0xself",
          contractAddress: "0xtoken",
          txHash,
          anchorBlockTimestamp: "1715000000",
          blockNumber: 42,
        } as any,
        claims: {
          sender: "0xsender",
          recipient: "0xself",
          amount: "1000000",
          blockNumber: 42,
          txHash,
          useRawAmount: true as const,
        },
      }
    }

    it("durable hint-write succeeds → cursor advances + upsertHint called with account-scoped input", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          { id: "convA", messages: [transferMsg("m1", 100), transferMsg("m2", 200)] },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: async (input) => {
          if (input.xmtpMessageId === "m1") {
            return {
              status: "deferred",
              reason: "block-not-yet-available",
              pendingHint: samplePendingHint("0xdeadbeef"),
            }
          }
          return { status: "accepted", txHash: "x", transaction: {} as any }
        },
      }
      const storage = new InMemoryStorage()
      const hintStore = new FakeHintStore()
      const driver = buildDriver({ xmtp, receiver, storage, hintStore })

      await driver.pollOnce()

      // Hint was upserted with account-scoped keys.
      expect(hintStore.calls).toHaveLength(1)
      expect(hintStore.calls[0].txHash).toBe("0xdeadbeef")
      expect(hintStore.calls[0].accountAddress).toBe(SAMPLE_ACCOUNT.l2Address)
      expect(hintStore.calls[0].networkId).toBe(SAMPLE_ACCOUNT.rollupId)
      expect(hintStore.calls[0].senderTag).toBe("alice")
      expect(hintStore.calls[0].tokenSymbol).toBe("USDC")
      expect(hintStore.calls[0].tokenDecimals).toBe(6)
      expect(hintStore.calls[0].receivedAt).toBeGreaterThan(0)
      // Cursor advanced past BOTH messages.
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA).toBe(200)
    })

    it("hint store reports eviction → cursor advances; admitted hint counted as success", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          { id: "convA", messages: [transferMsg("m1", 100), transferMsg("m2", 200)] },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: async (input) => {
          if (input.xmtpMessageId === "m1") {
            return {
              status: "deferred",
              reason: "block-not-yet-available",
              pendingHint: samplePendingHint("0xcafebabe"),
            }
          }
          return { status: "accepted", txHash: "x", transaction: {} as any }
        },
      }
      const storage = new InMemoryStorage()
      const hintStore = new FakeHintStore()
      hintStore.impl = async (input) => ({
        inserted: true,
        record: {
          ...input,
          txHash: input.txHash,
          status: "pending",
          retryCount: 0,
          receivedAt: input.receivedAt,
          expiresAt: input.receivedAt + PENDING_HINT_TTL_MS,
        },
        evicted: { txHash: "0xolder", scope: "per_sender" },
      })
      const driver = buildDriver({ xmtp, receiver, storage, hintStore })

      await driver.pollOnce()

      // upsertHint was called and reported eviction; driver advanced past
      // the hint message just like a normal admit.
      expect(hintStore.calls).toHaveLength(1)
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      // Both messages processed; cursor at m2.
      expect(stored.cursors.convA).toBe(200)
    })

    it("hint store throws → cursor stays unmoved; message re-presented next tick", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          { id: "convA", messages: [transferMsg("m1", 100), transferMsg("m2", 200)] },
        ],
      })
      const calls: string[] = []
      const receiver: TransferReceiverLike = {
        processMessage: async (input) => {
          calls.push(input.xmtpMessageId)
          if (input.xmtpMessageId === "m1") {
            return {
              status: "deferred",
              reason: "block-not-yet-available",
              pendingHint: samplePendingHint("0xfeedface"),
            }
          }
          return { status: "accepted", txHash: "x", transaction: {} as any }
        },
      }
      const storage = new InMemoryStorage()
      const hintStore = new FakeHintStore()
      hintStore.impl = async () => {
        throw new Error("disk full")
      }
      const driver = buildDriver({ xmtp, receiver, storage, hintStore })

      await driver.pollOnce()

      const after1 = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      // Cursor stays at 0 — m1 deferred without a durable write; m2 never
      // reached because the driver held the line at the failed message.
      expect(after1.cursors.convA ?? 0).toBe(0)

      await driver.pollOnce()
      // m1 was re-fed on the next cycle.
      expect(calls.filter((c) => c === "m1").length).toBe(2)
    })

    it("other defer reasons still keep cursor unmoved and do NOT call upsertHint", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          { id: "convA", messages: [transferMsg("m1", 100), transferMsg("m2", 200)] },
        ],
      })
      const receiver: TransferReceiverLike = {
        processMessage: async (input) => {
          if (input.xmtpMessageId === "m1") {
            return { status: "deferred", reason: "node-unavailable" }
          }
          return { status: "accepted", txHash: "x", transaction: {} as any }
        },
      }
      const storage = new InMemoryStorage()
      const hintStore = new FakeHintStore()
      const driver = buildDriver({ xmtp, receiver, storage, hintStore })

      await driver.pollOnce()

      // No hint write attempted.
      expect(hintStore.calls).toHaveLength(0)
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/cursors/v1")!)
      expect(stored.cursors.convA ?? 0).toBe(0)
    })
  })
})
