import { describe, expect, it } from "vitest"
import { createMemoryKv, type KvStore } from "../../src/engine/kv"
import { watchNotifications, type NotificationSources } from "../../src/engine/notificationFeed"
import {
  createNotifications,
  NOTIFICATION_LIMIT,
  NOTIFICATION_WINDOW_MS,
  type NotificationEvent,
} from "../../src/engine/notifications"
import { APP_NOTIFICATION_STORAGE_KEY } from "../../src/engine/notificationsLegacy"
import { memoryStore } from "../../src/engine/store"
import type { Transaction } from "../../src/types/transactions"

const NOW = 1_800_000_000_000
const OLD = NOW - NOTIFICATION_WINDOW_MS - 1

const contact = (address: string, at = NOW): NotificationEvent => ({
  id: `contact:added:${address}`,
  at,
  kind: "contactAdded",
  data: { address, contactId: address },
})
const residuals = (count: number, at = NOW): NotificationEvent => ({
  id: "migration:residuals",
  at,
  kind: "migrationResiduals",
  data: { items: [{ kind: "transit", count }] },
})

describe("the firstSeenAt writer", () => {
  it("stamps an entry first seen within its window, and never one that settled before", () => {
    const n = createNotifications(createMemoryKv())
    n.observe(
      [{ id: "a", settledAt: NOW - 1000 }, { id: "b", settledAt: OLD }, { id: "c" }],
      [],
      NOW,
    )
    expect([...n.state.get().keys()]).toEqual(["a", "c"])
    expect(n.state.get().get("a")).toEqual({ id: "a", firstSeenAt: NOW })
    n.observe([{ id: "a", settledAt: NOW - 1000 }], [], NOW + 5)
    expect(n.state.get().get("a")?.firstSeenAt).toBe(NOW)
  })

  it("stamps an old ending whose live row it saw", () => {
    const n = createNotifications(createMemoryKv())
    n.observe([{ id: "live", pending: true }], [], NOW)
    n.observe([{ id: "done", settledAt: OLD, seenWith: "live" }], [], NOW)
    expect(n.has("done")).toBe(true)
  })

  it("forgets a retired id, unless it is listed again", () => {
    const n = createNotifications(createMemoryKv())
    n.observe([{ id: "failed" }, { id: "kept" }], [], NOW)
    n.observe([{ id: "kept" }], ["failed", "kept"], NOW)
    expect([...n.state.get().keys()]).toEqual(["kept"])
  })

  it("keeps the limit, dropping the oldest read rows, never unread or pending ones", () => {
    const n = createNotifications(createMemoryKv())
    const listed = Array.from({ length: NOTIFICATION_LIMIT + 2 }, (_, i) => ({ id: `e${i}` }))
    for (const [i, entry] of listed.entries()) n.observe([entry], [], NOW + i)
    expect(n.state.get().size).toBe(NOTIFICATION_LIMIT + 2)
    n.markRead(["e0", "e1", "e2"])
    n.observe([{ id: "e0", pending: true }], [], NOW)
    expect(n.has("e0")).toBe(true)
    expect(n.has("e1")).toBe(false)
    expect(n.has("e2")).toBe(false)
    expect(n.state.get().size).toBe(NOTIFICATION_LIMIT)
  })

  it("drops an event with its row", () => {
    const n = createNotifications(createMemoryKv())
    for (let i = 0; i <= NOTIFICATION_LIMIT; i++) {
      n.record(contact(`0x${i}`, NOW + i))
      n.observe([{ id: `contact:added:0x${i}` }], [], NOW + i)
    }
    n.markRead(["contact:added:0x0"])
    n.observe([], [], NOW)
    expect(n.events.get().has("contact:added:0x0")).toBe(false)
    expect(n.events.get().size).toBe(NOTIFICATION_LIMIT)
  })
})

describe("read and dismissed", () => {
  it("marks read once, and a dismissal reads it too", () => {
    const n = createNotifications(createMemoryKv())
    n.observe([{ id: "a" }, { id: "b" }], [], NOW)
    n.markRead(["a"], NOW + 1)
    n.markRead(["a"], NOW + 2)
    n.dismiss(["b"], NOW + 3)
    expect(n.state.get().get("a")).toMatchObject({ readAt: NOW + 1 })
    expect(n.state.get().get("b")).toMatchObject({ readAt: NOW + 3, dismissedAt: NOW + 3 })
  })
})

describe("events", () => {
  it("records a fact once", () => {
    const n = createNotifications(createMemoryKv())
    n.record(contact("0xa", NOW))
    n.record(contact("0xa", NOW + 9))
    expect(n.events.get().get("contact:added:0xa")?.at).toBe(NOW)
  })

  it("keeps an unchanged report's time and dismissal, and brings a changed one back, read", () => {
    const n = createNotifications(createMemoryKv())
    n.report(residuals(2, NOW))
    n.observe([{ id: "migration:residuals" }], [], NOW)
    n.dismiss(["migration:residuals"], NOW + 1)
    n.report(residuals(2, NOW + 2))
    expect(n.events.get().get("migration:residuals")?.at).toBe(NOW)
    expect(n.state.get().get("migration:residuals")?.dismissedAt).toBe(NOW + 1)
    n.report(residuals(3, NOW + 3))
    expect(n.events.get().get("migration:residuals")?.at).toBe(NOW + 3)
    expect(n.state.get().get("migration:residuals")).toMatchObject({ readAt: NOW + 1 })
    expect(n.state.get().get("migration:residuals")?.dismissedAt).toBeUndefined()
  })

  it("forgets a retracted one, so its next report rings anew", () => {
    const n = createNotifications(createMemoryKv())
    n.report(residuals(1))
    n.observe([{ id: "migration:residuals" }], [], NOW)
    n.retract("migration:residuals")
    expect(n.has("migration:residuals")).toBe(false)
  })

  it("persist across a reopen", async () => {
    const kv = createMemoryKv()
    const n = createNotifications(kv)
    await n.ready
    n.record(contact("0xa"))
    n.observe([{ id: "contact:added:0xa" }], [], NOW)
    const again = createNotifications(kv)
    expect(again.events.get().get("contact:added:0xa")).toEqual(contact("0xa"))
    expect(again.state.get().get("contact:added:0xa")).toEqual({
      id: "contact:added:0xa",
      firstSeenAt: NOW,
    })
  })
})

describe("the legacy bell", () => {
  const legacy = (entries: Record<string, unknown>[]): KvStore => {
    const kv = createMemoryKv()
    kv.setItem(
      APP_NOTIFICATION_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries.map((e) => [e.id, e]))),
    )
    return kv
  }
  const entry = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    title: "",
    description: "",
    timestampMs: NOW,
    read: false,
    target: { type: "x" },
    ...over,
  })

  it("carries every entry's state, and keeps the legacy key", () => {
    const kv = legacy([
      entry("transfer:receive:0x1", { read: true, readAt: NOW + 1 }),
      entry("bridge:withdrawal:w:done", { read: true, dismissedAt: NOW + 2 }),
      entry("registration:a:b"),
    ])
    const n = createNotifications(kv)
    expect([...n.state.get().values()]).toEqual([
      { id: "transfer:receive:0x1", firstSeenAt: NOW, readAt: NOW + 1 },
      { id: "bridge:withdrawal:w:done", firstSeenAt: NOW, readAt: NOW, dismissedAt: NOW + 2 },
      { id: "registration:a:b", firstSeenAt: NOW },
    ])
    expect(n.events.get().size).toBe(0)
    expect(kv.getItem(APP_NOTIFICATION_STORAGE_KEY)).not.toBeNull()
  })

  it("rebuilds the facts no record holds from their ids and targets", () => {
    const n = createNotifications(
      legacy([
        entry("reorg:failed:0xab:1", {
          description: "This payment to you was reverted by the network and did not complete",
          target: { type: "reorg.txDetail", txHash: "0xAB" },
        }),
        entry("reorg:reconfirmed:0xab:1", { title: "Withdrawal resumed" }),
        entry("contact:added:0xc", { target: { type: "contact.added", contactId: "bo" } }),
        entry("paylink:claim-reversed:0xp", { target: { type: "paylink.claimed", txHash: "0xP" } }),
        entry("paylink:reclaimable:0xp", {
          target: { type: "paylink.reclaimable", txHash: "0xP" },
        }),
        entry("migration:run", { description: "Your upgrade is paused. Open it to continue." }),
      ]),
    )
    const data = Object.fromEntries([...n.events.get()].map(([id, e]) => [id, e.data]))
    expect(data).toEqual({
      "reorg:failed:0xab:1": { outcome: "failed", txHash: "0xAB", incoming: true },
      "reorg:reconfirmed:0xab:1": { outcome: "reconfirmed", txHash: "0xab", withdrawal: true },
      "contact:added:0xc": { address: "0xc", contactId: "bo", tag: "bo" },
      "paylink:claim-reversed:0xp": { txHash: "0xP" },
      "paylink:reclaimable:0xp": { txHash: "0xP" },
      "migration:run": { stop: "paused" },
    })
  })

  it("keeps state only where the facts cannot be rebuilt", () => {
    const n = createNotifications(
      legacy([entry("migration:residuals"), entry("reorg:failed:0xab:1", { description: "?" })]),
    )
    expect(n.events.get().size).toBe(0)
    expect(n.state.get().size).toBe(2)
  })

  it("reads nothing from a blob it cannot parse", () => {
    const kv = createMemoryKv()
    kv.setItem(APP_NOTIFICATION_STORAGE_KEY, "{")
    expect(createNotifications(kv).state.get().size).toBe(0)
  })
})

describe("watchNotifications", () => {
  it("stamps entries as the records change, until unsubscribed", () => {
    const n = createNotifications(createMemoryKv())
    const receive = (hash: string) =>
      ({
        id: hash,
        action: "receive",
        txHash: hash,
        timestamp: Date.now(),
        amountAtomic: 0n,
      } as Transaction)
    const none = { records: [], hydrated: true }
    const sources = memoryStore<NotificationSources>({
      rows: [receive("0xa")],
      deposits: none,
      withdrawals: none,
      upgrades: { items: [] },
      processing: new Map(),
      registrations: [],
      operations: { ended: [], running: [] },
    })
    const clock = memoryStore(Date.now())
    const stop = watchNotifications(sources.readonly, clock.readonly, n)
    expect(n.has("transfer:receive:0xa")).toBe(true)
    sources.update((s) => ({ ...s, rows: [...s.rows, receive("0xb")] }))
    expect(n.has("transfer:receive:0xb")).toBe(true)
    stop()
    sources.update((s) => ({ ...s, rows: [...s.rows, receive("0xc")] }))
    expect(n.has("transfer:receive:0xc")).toBe(false)
  })
})
