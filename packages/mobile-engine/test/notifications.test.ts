import {
  createNotifications,
  createOperations,
  memoryBackend,
  memoryStore,
  openDatabase,
  type NotificationEntry,
  type NotificationSources,
  type TokenTransaction,
} from "@obsidion/front-core/headless"
import { notificationText } from "@obsidion/wallet-features/flows/notifications/notificationText"
import { bell } from "@obsidion/wallet-features/notifications/notifications"
import { describe, expect, it, vi } from "vitest"
import { notificationItem, openNotifications } from "../src/app/notifications"
import type { ContactAsk } from "../src/app/requestNotices"

const HASH = `0x${"ab".repeat(32)}`

const receive = (target: NotificationEntry["target"]): NotificationEntry => ({
  id: `transfer:receive:${HASH}`,
  about: {
    kind: "receive",
    tx: {
      amountAtomic: 25n * 10n ** 18n,
      token: { decimals: 18 },
      from: "leo",
    } as TokenTransaction,
  },
  timestampMs: 1_700_000_000_000,
  severity: "success",
  icon: "arrow.down.left",
  pending: false,
  read: false,
  firstSeenAt: 1_700_000_000_000,
  target,
})

describe("notificationItem", () => {
  it("words an entry as the web's bell does, and names the transaction its row opens", () => {
    const entry = receive({ type: "transfer.txDetail", txHash: HASH })
    expect(notificationItem(entry)).toEqual({
      id: entry.id,
      ...notificationText(entry),
      ts: entry.timestampMs,
      severity: "success",
      icon: "arrow.down.left",
      pending: false,
      read: false,
      txHash: HASH,
    })
  })

  it("names a withdrawal's L2 transaction", () => {
    const target = {
      type: "bridge.txDetail",
      bridgeKind: "withdrawal",
      sourceId: "w1",
      l2TxHash: HASH,
    } as const
    expect(notificationItem(receive(target)).txHash).toBe(HASH)
  })

  it("names no transaction for an entry that opens none", () => {
    expect(notificationItem(receive({ type: "migration.run" }))).not.toHaveProperty("txHash")
  })
})

describe("openNotifications", () => {
  /** Nothing the web's bell reads holds a record yet. */
  const SOURCES: NotificationSources = {
    rows: [],
    links: [],
    oldVersionWithdrawals: [],
    rotations: [],
    deposits: { records: [], loaded: true, failed: false },
    withdrawals: { records: [], hydrated: true },
    bridgeIns: { records: [], hydrated: true },
    upgrades: { items: [], recipients: new Set(), loaded: true },
    moves: [],
    processing: new Map(),
    registrations: [],
    operations: { ended: [], running: [], records: [] },
    loaded: true,
  }
  const NOW = 1_800_000_000_000
  const ask = (id: string, ts: number): ContactAsk => ({
    id,
    requestId: id,
    tag: "ada",
    amount: "$10.00",
    ts,
  })

  it("lists the contacts' requests and reminders beside the bell's entries, and marks or clears them as the person acts", async () => {
    const db = openDatabase(memoryBackend())
    const notifications = createNotifications({ db, now: () => NOW })
    const operations = createOperations({ db, now: () => NOW })
    await Promise.all([notifications.ready, operations.ready])
    const seconds = memoryStore(NOW)
    const session = {
      bell: bell(memoryStore(SOURCES), memoryStore({ settled: true }), notifications, seconds),
      notifications,
      operations,
      db,
    }
    const asks = memoryStore([
      { ...ask("from-bo", NOW), id: "from-bo:reminder", reminder: true as const },
      ask("from-ada", NOW - 1),
      ask("from-bo", NOW - 2),
    ])
    const list = openNotifications(
      session,
      { now: () => NOW, seconds: seconds.readonly },
      asks.readonly,
      memoryStore(["from-ada", "from-bo", "from-bo:reminder"]).readonly,
    )
    const off = list.list.subscribe(() => {})
    const added = {
      id: "contact:added:0xa",
      at: NOW,
      kind: "contactAdded",
      data: { address: "0xa", contactId: "0xa" },
    } as const
    await notifications.record(added)
    await notifications.observe([{ id: added.id }], [], NOW, true)
    await vi.waitFor(() => {
      expect(list.list.get().items).toHaveLength(1)
      expect(list.list.get().requests).toHaveLength(3)
    })
    const requests = () => list.list.get().requests.map(({ id, read }) => [id, read])

    list.action({ action: "hide" })
    expect(requests()).toEqual([
      ["from-bo:reminder", false],
      ["from-ada", false],
      ["from-bo", false],
    ])

    list.action({ action: "show" })
    list.action({ action: "openRequest", id: "from-bo" })
    expect(requests()).toEqual([
      ["from-bo:reminder", true],
      ["from-ada", false],
      ["from-bo", true],
    ])

    list.action({ action: "hide" })
    expect(requests()).toEqual([
      ["from-bo:reminder", true],
      ["from-ada", true],
      ["from-bo", true],
    ])

    list.action({ action: "dismissRequest", id: "from-ada" })
    list.action({ action: "dismissRequest", id: "from-bo:reminder" })
    expect(requests()).toEqual([["from-bo", true]])

    list.action({ action: "clear" })
    await vi.waitFor(() => expect(list.list.get()).toEqual({ items: [], requests: [] }))
    off()
    list.close()
  })
})
