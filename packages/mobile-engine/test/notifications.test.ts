import {
  createNotifications,
  createOperations,
  derived,
  memoryBackend,
  memoryStore,
  openDatabase,
  type NotificationEntry,
  type NotificationSources,
  type OperationRecord,
  type PaymentRequest,
  type SipaDeposit,
  type SplitRecord,
  type TokenTransaction,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  notificationText,
  type ClaimSources,
} from "@obsidion/wallet-features/flows/notifications/notificationText"
import { bell } from "@obsidion/wallet-features/notifications/notifications"
import { describe, expect, it, vi } from "vitest"
import { notificationItem, openNotifications } from "../src/app/notifications"
import { copy as addCopy } from "../src/app/notifications.copy"
import type { ContactAsk } from "../src/app/requestNotices"
import type { NotificationItem } from "../src/protocol"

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

/** A key's add as the web's bell lists it, under `id`, the web's `backup-add:` and the attempt. */
const add = (
  id: string,
  about: Partial<Extract<NotificationEntry["about"], { kind: "backupAdd" }>>,
): NotificationEntry => ({
  ...receive({ type: "backup.add" }),
  id,
  about: { kind: "backupAdd", step: 4, ...about },
})

describe("notificationItem", () => {
  it("words an entry as the web's bell does, and names the row it opens by its transaction", () => {
    const entry = receive({ type: "transfer.txDetail", txHash: HASH })
    expect(notificationItem(entry)).toEqual({
      id: entry.id,
      ...notificationText(entry),
      ts: entry.timestampMs,
      severity: "success",
      icon: "arrow.down.left",
      pending: false,
      read: false,
      opens: { tx: HASH },
    })
  })

  it.each<{ target: NotificationEntry["target"]; opens: NotificationItem["opens"] }>([
    { target: { type: "paylink.claimed", txHash: HASH }, opens: { tx: HASH } },
    { target: { type: "paylink.reclaimable", txHash: HASH }, opens: { tx: HASH } },
    { target: { type: "reorg.txDetail", txHash: HASH }, opens: { tx: HASH } },
    {
      target: { type: "bridge.txDetail", bridgeKind: "deposit", sourceId: "0xab:3" },
      opens: { deposit: "0xab:3" },
    },
    {
      target: { type: "bridge.txDetail", bridgeKind: "withdrawal", sourceId: "w1" },
      opens: { withdrawal: "w1" },
    },
    {
      target: { type: "bridge.txDetail", bridgeKind: "withdrawal", sourceId: "w1", l2TxHash: HASH },
      opens: { withdrawal: "w1", tx: HASH },
    },
    { target: { type: "request.share", requestId: "r1" }, opens: { request: "r1" } },
    // In place of the web's Passkeys sheet.
    { target: { type: "backup.add" }, opens: { protection: true } },
  ])("names where the web opens $target.type: $opens", ({ target, opens }) => {
    expect(notificationItem(receive(target)).opens).toEqual(opens)
  })

  describe("a key's add", () => {
    const phoneAdd = { phoneKeyAttempts: ["a1"], phoneKeyListed: false }

    it("names the phone key while its record says the add is for one, and a backup passkey else", () => {
      const live = add("backup-add:a1:live", { step: 3 })
      expect(notificationItem(live, phoneAdd)).toMatchObject({
        title: addCopy.phoneKey.live,
        description: notificationText(live).description,
      })
      expect(notificationItem(live).title).toBe(addCopy.backupPasskey.live)
      const yours = add("backup-add:a1:live", { step: 2, waiting: "you" })
      expect(notificationItem(yours, phoneAdd).title).toBe(addCopy.phoneKey.you)
      const held = add("backup-add:a1:attention:5", { outcome: "attention" })
      expect(notificationItem(held, phoneAdd)).toMatchObject({
        title: addCopy.phoneKey.attention,
        description: addCopy.attentionDescription,
      })
    })

    it("names the account's listed phone key once a protected add's record is gone, and only then", () => {
      const listed = { phoneKeyAttempts: [], phoneKeyListed: true }
      const protectedAdd = add("backup-add:a2", { outcome: "protected" })
      expect(notificationItem(protectedAdd, listed)).toMatchObject({
        title: notificationText(protectedAdd).title,
        description: addCopy.phoneKey.protectedDescription,
      })
      expect(notificationItem(add("backup-add:a2", { outcome: "stopped" }), listed)).toMatchObject({
        title: addCopy.backupPasskey.stopped,
        description: addCopy.stoppedDescription,
      })
    })
  })

  it.each([
    { type: "migration.run" },
    { type: "upgrade.run", run: "runs/1" },
    { type: "bridgeIn.detail", id: HASH },
    { type: "transfer.pending" },
  ] as const)("names no row for an entry the app has none for: $type", (target) => {
    expect(notificationItem(receive(target))).not.toHaveProperty("opens")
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
    requests: [],
    contactTags: new Set(),
    processing: new Map(),
    registrations: [],
    operations: { ended: [], running: [], records: [] },
    bugReports: [],
    loaded: true,
  }
  const NOW = 1_800_000_000_000
  const ask = (id: string, ts: number): ContactAsk => ({
    id,
    tag: "ada",
    amount: "$10.00",
    ts,
  })

  it("lists the contacts' requests beside the bell's entries, and marks or clears them as the person acts", async () => {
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
    const asks = memoryStore([ask("from-ada", NOW - 1), ask("from-bo", NOW - 2)])
    const list = openNotifications(
      session,
      { now: () => NOW, seconds: seconds.readonly },
      asks.readonly,
      memoryStore(["from-ada", "from-bo"]).readonly,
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
      expect(list.list.get().requests).toHaveLength(2)
    })
    const requests = () => list.list.get().requests.map(({ id, read }) => [id, read])

    list.action({ action: "hide" })
    expect(requests()).toEqual([
      ["from-ada", false],
      ["from-bo", false],
    ])

    list.action({ action: "show" })
    list.action({ action: "openRequest", id: "from-bo" })
    expect(requests()).toEqual([
      ["from-ada", false],
      ["from-bo", true],
    ])

    list.action({ action: "hide" })
    expect(requests()).toEqual([
      ["from-ada", true],
      ["from-bo", true],
    ])

    list.action({ action: "dismissRequest", id: "from-ada" })
    expect(requests()).toEqual([["from-bo", true]])

    list.action({ action: "clear" })
    await vi.waitFor(() => expect(list.list.get()).toEqual({ items: [], requests: [] }))
    off()
    list.close()
  })

  it("names an add of this phone's key once its record is gone, from the attempts it kept", async () => {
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
    const open = (attempts: readonly string[]) =>
      openNotifications(
        session,
        { now: () => NOW, seconds: seconds.readonly },
        memoryStore<readonly ContactAsk[]>([]).readonly,
        memoryStore<readonly string[] | undefined>([]).readonly,
        { attempts: memoryStore(attempts).readonly, phoneKeyListed: false },
      )
    // One page sees the add's record, which names this phone's key.
    const first = open(["a1"])
    const offFirst = first.list.subscribe(() => {})
    await vi.waitFor(async () => expect(await db.get("mobile/phoneKeyAdds")).toContain("a1"))
    offFirst()
    first.close()

    // The records are gone, and the bell keeps each add's end.
    const stopped = (attempt: string) =>
      notifications.record({
        id: `backup-add:${attempt}`,
        at: NOW,
        kind: "backupAddEnded",
        data: { step: 2, outcome: "stopped", endedAt: NOW },
      })
    await Promise.all([stopped("a1"), stopped("a2")])
    const next = open([])
    const offNext = next.list.subscribe(() => {})
    const titles = () => new Map(next.list.get().items.map(({ id, title }) => [id, title]))
    await vi.waitFor(() =>
      expect(titles()).toEqual(
        new Map([
          ["backup-add:a1", addCopy.phoneKey.stopped],
          ["backup-add:a2", addCopy.backupPasskey.stopped],
        ]),
      ),
    )
    offNext()
    next.close()
  })

  it("leaves out a request link that published, and keeps a failed one and a send", async () => {
    const db = openDatabase(memoryBackend())
    const notifications = createNotifications({ db, now: () => NOW })
    const operations = createOperations({ db, now: () => NOW })
    await Promise.all([notifications.ready, operations.ready])
    const ended = (
      operationId: string,
      flow: string,
      summary: string,
      state: "settled" | "failed",
      at: number,
    ): OperationRecord => ({ operationId, flow, summary, state, startedAt: at - 1, endedAt: at })
    const records = [
      ended("request-link_0x0a_1", "request-link", "$25.00 request link", "settled", NOW - 1),
      ended("request-link_0x0b_2", "request-link", "$25.00 request link", "failed", NOW - 2),
      ended("send-3", "send", "$12.00 to @ada", "settled", NOW - 3),
    ]
    const seconds = memoryStore(NOW)
    const sources = { ...SOURCES, operations: { ended: records, running: [], records } }
    const session = {
      bell: bell(memoryStore(sources), memoryStore({ settled: true }), notifications, seconds),
      notifications,
      operations,
      db,
    }
    const list = openNotifications(
      session,
      { now: () => NOW, seconds: seconds.readonly },
      memoryStore<readonly ContactAsk[]>([]).readonly,
      memoryStore<readonly string[] | undefined>([]).readonly,
    )
    const { items } = list.list.get()
    expect(items.map(({ id }) => id)).toEqual(["operation:request-link_0x0b_2", "operation:send-3"])
    expect(items.filter(({ read }) => !read)).toHaveLength(2)
    list.close()
  })

  it("leaves out a contact's request, a split share or not, and lists a payer's word that they paid a link", async () => {
    const db = openDatabase(memoryBackend())
    const notifications = createNotifications({ db, now: () => NOW })
    const operations = createOperations({ db, now: () => NOW })
    await Promise.all([notifications.ready, operations.ready])
    const share: PaymentRequest = {
      id: `0x${"12".repeat(32)}`,
      contactTag: "ada",
      asset: "USDC",
      direction: "incoming",
      status: "pending",
      createdAt: NOW - 1_000,
      amountAtomic: "10000000",
      tokenDecimals: 6,
      splitShare: true,
    }
    const asked: PaymentRequest = { ...share, id: `0x${"34".repeat(32)}`, splitShare: undefined }
    const claimed: PaymentRequest = {
      ...share,
      id: `0x${"56".repeat(32)}`,
      contactTag: "",
      direction: "outgoing",
      kind: "link",
      splitShare: undefined,
      claimedPaid: { method: 0, at: NOW - 500 },
    }
    const send: OperationRecord = {
      operationId: "send-3",
      flow: "send",
      summary: "$12.00 to @ada",
      state: "settled",
      startedAt: NOW - 4,
      endedAt: NOW - 3,
    }
    const sources = {
      ...SOURCES,
      requests: [share, asked, claimed],
      contactTags: new Set(["ada"]),
      operations: { ended: [send], running: [], records: [send] },
    }
    const seconds = memoryStore(NOW)
    const session = {
      bell: bell(memoryStore(sources), memoryStore({ settled: true }), notifications, seconds),
      notifications,
      operations,
      db,
    }
    const list = openNotifications(
      session,
      { now: () => NOW, seconds: seconds.readonly },
      memoryStore<readonly ContactAsk[]>([]).readonly,
      memoryStore<readonly string[] | undefined>([]).readonly,
    )
    const off = list.list.subscribe(() => {})
    await notifications.observe(
      [
        { id: `split-share:${share.id}` },
        { id: `incoming-request:${asked.id}` },
        { id: `claimed-paid:${claimed.id}` },
      ],
      [],
      NOW,
      true,
    )
    await vi.waitFor(() =>
      expect(list.list.get().items.map(({ id }) => id)).toEqual([
        "operation:send-3",
        `claimed-paid:${claimed.id}`,
      ]),
    )
    off()
    list.close()
  })

  it("lists a decline, which opens the payer's chat, or the split in a page that opens splits", async () => {
    const db = openDatabase(memoryBackend())
    const notifications = createNotifications({ db, now: () => NOW })
    const operations = createOperations({ db, now: () => NOW })
    await Promise.all([notifications.ready, operations.ready])
    const declined: PaymentRequest = {
      id: "0x01",
      contactTag: "cara",
      payerAddress: "0x0c",
      asset: "USDC",
      direction: "outgoing",
      kind: "contact",
      status: "declined",
      createdAt: NOW - 1_000,
      declinedAt: NOW - 400,
      amountAtomic: "10000000",
      tokenDecimals: 6,
    }
    const share = {
      ...declined,
      id: "0x02",
      declinedAt: NOW - 500,
      split: { index: 2, share: 0 },
    }
    const seconds = memoryStore(NOW)
    const sources = { ...SOURCES, requests: [declined, share] }
    const session = {
      bell: bell(memoryStore(sources), memoryStore({ settled: true }), notifications, seconds),
      notifications,
      operations,
      db,
    }
    const claims = memoryStore<ClaimSources>({ methods: [], splits: [], contacts: [] }).readonly
    const [all, without] = [true, false].map((splits) =>
      openNotifications(
        session,
        { now: () => NOW, seconds: seconds.readonly },
        memoryStore<readonly ContactAsk[]>([]).readonly,
        memoryStore<readonly string[] | undefined>([]).readonly,
        undefined,
        claims,
        splits,
      ),
    )
    const off = all!.list.subscribe(() => {})
    const ids = [{ id: "request-declined:0x01" }, { id: "request-declined:0x02" }]
    await notifications.observe(ids, [], NOW, true)
    const chat = {
      opens: { chat: "cara", address: "0x0c" },
      title: expect.stringContaining("cara"),
    }
    await vi.waitFor(() =>
      expect(all!.list.get().items).toMatchObject([chat, { opens: { split: 2 } }]),
    )
    expect(without!.list.get().items).toMatchObject([chat])
    expect(without!.list.get().items).toHaveLength(1)
    off()
    all!.close()
    without!.close()
  })

  it("lists a payer's word that they paid a split's share, naming them, in a page that opens splits", async () => {
    const db = openDatabase(memoryBackend())
    const notifications = createNotifications({ db, now: () => NOW })
    const operations = createOperations({ db, now: () => NOW })
    await Promise.all([notifications.ready, operations.ready])
    const claimed: PaymentRequest = {
      id: `0x${"56".repeat(32)}`,
      contactTag: "",
      asset: "USDC",
      direction: "outgoing",
      kind: "link",
      status: "pending",
      createdAt: NOW - 1_000,
      amountAtomic: "10000000",
      tokenDecimals: 6,
      split: { index: 2, share: 0 },
      claimedPaid: { method: 0, at: NOW - 500 },
    }
    const seconds = memoryStore(NOW)
    const sources = { ...SOURCES, requests: [claimed] }
    const session = {
      bell: bell(memoryStore(sources), memoryStore({ settled: true }), notifications, seconds),
      notifications,
      operations,
      db,
    }
    const dinner = { index: 2, shares: [{ payer: { name: "Cara" } }] } as unknown as SplitRecord
    const claims = memoryStore<ClaimSources>({ methods: [], splits: [dinner], contacts: [] })
    const opened = (splits: boolean) =>
      openNotifications(
        session,
        { now: () => NOW, seconds: seconds.readonly },
        memoryStore<readonly ContactAsk[]>([]).readonly,
        memoryStore<readonly string[] | undefined>([]).readonly,
        undefined,
        claims.readonly,
        splits,
      )
    const list = opened(true)
    const without = opened(false)
    const off = list.list.subscribe(() => {})
    await notifications.observe([{ id: `claimed-paid:${claimed.id}` }], [], NOW, true)
    await vi.waitFor(() =>
      expect(list.list.get().items).toMatchObject([
        { opens: { split: 2 }, title: expect.stringContaining("Cara") },
      ]),
    )
    expect(without.list.get().items).toEqual([])
    off()
    list.close()
    without.close()
  })

  it("marks a tapped entry read on the spot, keeps it listed, and marks a live one read as it opens", async () => {
    const db = openDatabase(memoryBackend())
    const notifications = createNotifications({ db, now: () => NOW })
    const operations = createOperations({ db, now: () => NOW })
    await Promise.all([notifications.ready, operations.ready])
    await operations.begin(
      { operationId: "send-3", flow: "send", summary: "$12.00 to @ada" },
      NOW - 4,
    )
    await operations.apply("send-3", { type: "settled", at: NOW - 3 })
    const releasing = {
      localId: "w1",
      l2TxHash: HASH,
      recipient: `0x${"0e".repeat(20)}`,
      phase: "awaiting_proven",
      amount: "25",
      startTime: NOW - 2,
    } as unknown as WithdrawalRecord
    // The bell reads the operations from their store, as the Session's sources do.
    const sources = derived(
      [operations.ended, operations.running, operations.view] as const,
      (ended, running, { records }): NotificationSources => ({
        ...SOURCES,
        withdrawals: { records: [releasing], hydrated: true },
        operations: { ended, running, records },
      }),
    )
    const seconds = memoryStore(NOW)
    const session = {
      bell: bell(sources, memoryStore({ settled: true }), notifications, seconds),
      notifications,
      operations,
      db,
    }
    const list = openNotifications(
      session,
      { now: () => NOW, seconds: seconds.readonly },
      memoryStore<readonly ContactAsk[]>([]).readonly,
      memoryStore<readonly string[] | undefined>([]).readonly,
    )
    const off = list.list.subscribe(() => {})
    const added = {
      id: "contact:added:0xa",
      at: NOW - 1,
      kind: "contactAdded",
      data: { address: "0xa", contactId: "0xa" },
    } as const
    await notifications.record(added)
    await notifications.observe(
      [{ id: added.id }, { id: "bridge:withdrawal:w1:inflight" }],
      [],
      NOW,
      true,
    )
    const items = () => list.list.get().items.map(({ id, read }) => [id, read])
    await vi.waitFor(() =>
      expect(items()).toEqual([
        ["contact:added:0xa", false],
        ["bridge:withdrawal:w1:inflight", false],
        ["operation:send-3", false],
      ]),
    )

    list.action({ action: "read", id: added.id })
    list.action({ action: "read", id: "operation:send-3" })
    list.action({ action: "open", id: "bridge:withdrawal:w1:inflight" })
    await vi.waitFor(() =>
      expect(items()).toEqual([
        ["contact:added:0xa", true],
        ["bridge:withdrawal:w1:inflight", true],
        ["operation:send-3", true],
      ]),
    )
    expect(() => list.action({ action: "read", id: "gone" })).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
    off()
    list.close()
  })
})

describe("a bridge entry on its way", () => {
  const live = (about: NotificationEntry["about"]): NotificationEntry => ({
    ...receive({ type: "migration.run" }),
    id: "bridge:live",
    about,
  })
  const withdrawal = {
    localId: "w1",
    phase: "l2_mined",
    amount: "25",
    startTime: 0,
  } as unknown as WithdrawalRecord

  it("leads a withdrawal's words with its figure signed -, as it takes from the balance", () => {
    const entry = live({
      kind: "bridgeLive",
      item: { kind: "bridge.withdrawal", record: withdrawal },
      migration: false,
    })
    const { description } = notificationItem(entry)
    expect(description).toBe(`-${notificationText(entry).description}`)
    expect(description).toMatch(/^-\$25/)
  })

  it("leads a deposit's words with its figure signed +, as it adds to the balance", () => {
    const record = {
      phase: "sweeping",
      amountAtomic: (5n * 10n ** 18n).toString(),
      fee: "500000000000000000",
      tokenDecimals: 18,
      tokenAddress: `0x${"cd".repeat(20)}`,
      walletAddress: `0x${"ef".repeat(20)}`,
    } as unknown as SipaDeposit
    const entry = live({
      kind: "bridgeLive",
      item: { kind: "bridge.sipaDeposit", record },
      migration: false,
    })
    const { description } = notificationItem(entry)
    expect(description).toBe(`+${notificationText(entry).description}`)
    expect(description).toMatch(/^\+\$4\.5/)
  })

  it("keeps the web's words for an upgrade and a Savings move", () => {
    for (const about of [
      {
        kind: "bridgeLive",
        item: { kind: "bridge.withdrawal", record: withdrawal },
        migration: true,
      },
      {
        kind: "bridgeLive",
        item: { kind: "bridge.withdrawal", record: withdrawal },
        migration: false,
        move: { direction: "out" },
      },
    ] as NotificationEntry["about"][]) {
      const entry = live(about)
      expect(notificationItem(entry).description).toBe(notificationText(entry).description)
    }
  })
})
