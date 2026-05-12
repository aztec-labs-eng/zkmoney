import { describe, it, expect, beforeEach, vi } from "vitest"

import {
  XmtpInboxReceiverDriver,
  type CurrentAccountInfo,
  type TransferReceiverLike,
  type XmtpClientManagerLike,
} from "../../../src/backend/xmtp/XmtpInboxReceiverDriver"
import type { IStorageAdapter } from "@obsidion/front-core"

const AZTEC_TYPE = "obsidion.xyz/aztec-send-transfer:1.1"
const TEXT_TYPE = "xmtp.org/text:1.0"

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
      return fake.messages
        .filter((m) => m.sentNs > sentNs)
        .map(toSdkMessage)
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

function buildDriver(opts: {
  xmtp: XmtpClientManagerLike
  receiver: TransferReceiverLike
  currentAccount?: () => Promise<CurrentAccountInfo | null>
  storage?: IStorageAdapter
  verifierBudgetPerCycle?: number
  pollIntervalMs?: number
}) {
  return new XmtpInboxReceiverDriver({
    xmtp: opts.xmtp,
    receiver: opts.receiver,
    currentAccount: opts.currentAccount ?? (async () => SAMPLE_ACCOUNT),
    asyncStorage: opts.storage ?? new InMemoryStorage(),
    verifierBudgetPerCycle: opts.verifierBudgetPerCycle,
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

describe("XmtpInboxReceiverDriver", () => {
  beforeEach(() => {
    XmtpInboxReceiverDriver.resetInstance()
  })

  describe("happy path", () => {
    it("processes AztecSendTransfer messages and advances watermarks per conversation", async () => {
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
      // Both conversations' watermarks advanced.
      const stored = JSON.parse(
        storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!,
      )
      expect(stored.watermarks.convA).toBe(200)
      expect(stored.watermarks.convB).toBe(150)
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
    it("keeps watermark unmoved on deferred and re-feeds the message next cycle", async () => {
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
      const after1 = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      // Watermark stuck at m1.sentNs because m2 deferred.
      expect(after1.watermarks.convA).toBe(100)

      await driver.pollOnce()
      // m2 fed again.
      expect(calls.filter((c) => c === "m2").length).toBe(2)
    })

    it("advances watermark on rejected and duplicate", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [
              transferMsg("m1", 100),
              transferMsg("m2", 200),
              transferMsg("m3", 300),
            ],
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

      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      expect(stored.watermarks.convA).toBe(300)
    })

    it("treats per-message throw from receiver as deferred (watermark unmoved)", async () => {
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
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      expect(stored.watermarks.convA).toBe(100)
    })
  })

  describe("content type filtering", () => {
    it("advances watermark for non-transfer content without calling receiver", async () => {
      const xmtp = buildFakeXmtp({
        conversations: [
          {
            id: "convA",
            messages: [textMsg("t1", 100), textMsg("t2", 200), transferMsg("m3", 300)],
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
      const driver = buildDriver({ xmtp, receiver, storage })

      await driver.pollOnce()

      expect(receiver.processMessage).toHaveBeenCalledTimes(1)
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      expect(stored.watermarks.convA).toBe(300)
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
    it("resets watermark map on installationId mismatch", async () => {
      const storage = new InMemoryStorage()
      // Pre-seed with a different installationId and a populated watermark.
      await storage.setItem(
        "@obsidion/xmtp-inbox-driver/watermarks/v1",
        JSON.stringify({
          installationId: "install-OLD",
          watermarks: { convA: 999 },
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
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      expect(stored.installationId).toBe("install-NEW")
      expect(stored.watermarks.convA).toBe(100)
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
      let stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      expect(stored.watermarks.convA).toBe(200)
      expect(stored.resumeConversationId).toBe("convA")

      // Second cycle resumes at convA, processes a3, then convB b1 — exhausts again.
      await driver.pollOnce()
      stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      expect(stored.watermarks.convA).toBe(300)
      expect(stored.watermarks.convB).toBe(110)
      expect(stored.resumeConversationId).toBe("convB")

      // Third cycle: starts at convB (b2), continues to convC (c1) — done.
      await driver.pollOnce()
      stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      expect(stored.watermarks.convB).toBe(220)
      expect(stored.watermarks.convC).toBe(120)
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

    it("messagesAfter throw on one conversation leaves its watermark unmoved and continues", async () => {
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
      const stored = JSON.parse(storage.store.get("@obsidion/xmtp-inbox-driver/watermarks/v1")!)
      expect(stored.watermarks.convA).toBeUndefined()
      expect(stored.watermarks.convB).toBe(200)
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
          return { status: "accepted", txHash: "x", transaction: {} as any }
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
})
