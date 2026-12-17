/** A bell's flow: its toasts leave one at a time on the page clock, and a close marks the list read. */
import { describe, expect, it } from "vitest"
import {
  createNotifications,
  createOperations,
  memoryBackend,
  memoryStore,
  openDatabase,
  type NotificationEntry,
  type NotificationEvent,
  type NotificationSources,
} from "@obsidion/front-core/headless"
import { bell } from "../../../src/notifications/notifications"
import { openBellFlow, type NotificationScope } from "../../../src/flows/notifications/bellFlow"

const NOW = 1_800_000_000_000

const SOURCES: NotificationSources = {
  rows: [],
  links: [],
  oldVersionWithdrawals: [],
  bugReports: [],
  rotations: [],
  deposits: { records: [], loaded: true, failed: false },
  withdrawals: { records: [], hydrated: true },
  bridgeIns: { records: [], hydrated: true },
  upgrades: { items: [], recipients: new Set(), loaded: true },
  moves: [],
  processing: new Map(),
  registrations: [],
  requests: [],
  contactTags: new Set(),
  operations: { ended: [], running: [], records: [] },
  loaded: true,
}

const added = (address: string): NotificationEvent => ({
  id: `contact:added:${address}`,
  at: NOW,
  kind: "contactAdded",
  data: { address, contactId: address },
})

/** A started bell over real stores, a panel that opens and closes, and a page clock that ticks. */
async function world(scope?: NotificationScope) {
  let now = NOW
  const seconds = memoryStore(now)
  const db = openDatabase(memoryBackend())
  const notifications = createNotifications({ db, now: () => now })
  const operations = createOperations({ db, now: () => now })
  await Promise.all([notifications.ready, operations.ready])
  const open = memoryStore(false)
  const session = {
    bell: bell(memoryStore(SOURCES), memoryStore({ settled: true }), notifications, seconds),
    notifications,
    operations,
  }
  const clock = { now: () => now, seconds: seconds.readonly }
  let held = false
  const flow = openBellFlow({ session, open: open.readonly, clock }, () => ({ scope, held }))
  const shown = new AbortController()
  flow.start(shown.signal)
  /** Moves the page's clock on, ticking its seconds as the page does, and lets the beats it ends land. */
  const pass = async (ms: number) => {
    now += ms
    seconds.set(Math.floor(now / 1000) * 1000)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  /** A contact added now, listed and first seen as the bell's writer stamps it. */
  const add = async (address: string) => {
    await notifications.record(added(address))
    await notifications.observe([{ id: added(address).id }], [], now, true)
    return added(address).id
  }
  /** Opens and closes the panel, then lets the marks the close writes land. */
  const toggle = async () => {
    open.set(true)
    open.set(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const unread = () =>
    [...notifications.state.get().values()].filter((r) => r.readAt === undefined).map((r) => r.id)
  const head = () => flow.state.get().queue[0]?.id
  /** An open sheet or the keep-open notice holds the toasts, or lets them go, as the bell relists. */
  const hold = (next: boolean) => {
    held = next
    flow.relist()
  }
  return { flow, shown, open, pass, add, toggle, unread, head, hold, notifications }
}

describe("openBellFlow", () => {
  it("toasts an entry first listed after it starts, until the first tick at or past 8 s", async () => {
    const w = await world()
    await w.pass(500)
    const a = await w.add("0x1")
    expect(w.head()).toBe(a)
    await w.pass(7_500)
    expect(w.head()).toBe(a)
    await w.pass(1_000)
    expect(w.head()).toBeUndefined()
  })

  it("gives the next toast its own 8 s once the head leaves", async () => {
    const w = await world()
    const a = await w.add("0x1")
    await w.pass(3_000)
    const b = await w.add("0x2")
    expect(w.flow.state.get().queue.map((e) => e.id)).toEqual([a, b])
    await w.pass(5_000)
    expect(w.head()).toBe(b)
    await w.pass(7_000)
    expect(w.head()).toBe(b)
    await w.pass(1_000)
    expect(w.head()).toBeUndefined()
  })

  it("keeps its head while held, and gives it the whole 8 s once released", async () => {
    const w = await world()
    w.hold(true)
    const a = await w.add("0x1")
    await w.pass(9_000)
    expect(w.head()).toBe(a)
    w.hold(false)
    await w.pass(7_000)
    expect(w.head()).toBe(a)
    w.hold(true)
    await w.pass(9_000)
    expect(w.head()).toBe(a)
    w.hold(false)
    await w.pass(8_000)
    expect(w.head()).toBeUndefined()
  })

  it("moves on at once when the head is dismissed, and empties the queue when the panel opens", async () => {
    const w = await world()
    await w.add("0x1")
    const b = await w.add("0x2")
    w.flow.dropToast()
    expect(w.head()).toBe(b)
    w.open.set(true)
    expect(w.head()).toBeUndefined()
  })

  it("marks the listed entries read on each close, and only then", async () => {
    const w = await world()
    await w.add("0x1")
    await w.add("0x2")
    await w.toggle()
    expect(w.unread()).toEqual([])
    const c = await w.add("0x3")
    await w.pass(9_000)
    expect(w.unread()).toEqual([c])
    await w.toggle()
    expect(w.unread()).toEqual([])
  })

  it("marks an opened entry read and keeps it listed", async () => {
    const w = await world()
    const contact = await w.add("0x1")
    w.flow.opened({
      id: contact,
      target: { type: "contact.added", contactId: "0x1" },
      pending: false,
    } as NotificationEntry)
    await w.pass(0)
    const record = w.notifications.state.get().get(contact)
    expect(record?.readAt).toBe(NOW)
    expect(record?.dismissedAt).toBeUndefined()
  })

  it("leaves the other new entries unread when opening one closes the panel", async () => {
    const w = await world()
    const a = await w.add("0x1")
    const b = await w.add("0x2")
    w.open.set(true)
    w.flow.opened({
      id: a,
      target: { type: "contact.added", contactId: "0x1" },
      pending: false,
    } as NotificationEntry)
    w.open.set(false)
    await w.pass(0)
    expect(w.unread()).toEqual([b])
    await w.toggle()
    expect(w.unread()).toEqual([])
  })

  it("marks only its scope's entries read", async () => {
    const own = added("0x1").id
    const w = await world({ key: own, entry: (e) => e.id === own, operation: () => false })
    await w.add("0x1")
    const other = await w.add("0x2")
    await w.toggle()
    expect(w.unread()).toEqual([other])
  })

  it("marks and drops nothing once aborted, and arms its head again when restarted", async () => {
    const w = await world()
    const a = await w.add("0x1")
    w.shown.abort()
    await w.toggle()
    await w.pass(9_000)
    expect(w.unread()).toEqual([a])
    expect(w.head()).toBe(a)
    w.flow.start(new AbortController().signal)
    await w.pass(7_000)
    expect(w.head()).toBe(a)
    await w.pass(1_000)
    expect(w.head()).toBeUndefined()
  })
})
