import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  ActivityItem,
  EngineContacts,
  NotificationItem,
  RequestNotice,
} from "@obsidion/mobile-engine/protocol"
import { withRow } from "../../../src/logic/demo/demoRow.ts"
import {
  entryTap,
  listed,
  notificationMark,
  openedRow,
  requestWords,
  unreadCount,
  unseenRequest,
} from "../../../src/logic/notifications/notifications.ts"

const item = (over: Partial<NotificationItem> = {}): NotificationItem => ({
  id: "a",
  title: "Paylink claimed",
  description: "@leo paid you $25.00",
  ts: 1,
  severity: "success",
  icon: "checkmark.circle.fill",
  pending: false,
  read: false,
  ...over,
})

const notice = (over: Partial<RequestNotice> = {}): RequestNotice => ({
  id: "r",
  requestId: "r",
  tag: "ada",
  amount: "$25.00",
  ts: 1,
  read: false,
  ...over,
})

test("an entry's disc spins while its work runs, and turns bad on a failure", () => {
  assert.equal(notificationMark(item({ pending: true })), "pending")
  assert.deepEqual(notificationMark(item()), { icon: "check", tone: "brand" })
  assert.deepEqual(notificationMark(item({ severity: "error", icon: "xmark.circle.fill" })), {
    icon: "x-bold",
    tone: "bad",
  })
  assert.deepEqual(notificationMark(item({ icon: "sparkles" })), { icon: "bell", tone: "brand" })
})

test("the bell counts the entries and the requests not yet seen", () => {
  assert.equal(unreadCount(undefined), 0)
  assert.equal(
    unreadCount({
      items: [item(), item({ id: "b", read: true }), item({ id: "c" })],
      requests: [notice(), notice({ id: "s", read: true })],
    }),
    3,
  )
})

test("only a request Notifications lists unseen, or with an unseen reminder, is marked seen when it opens", () => {
  const seen = notice({ id: "s", requestId: "s", read: true })
  const notifications = { items: [], requests: [notice(), seen] }
  assert.equal(unseenRequest(notifications, notice().id), true)
  assert.equal(unseenRequest(notifications, "s"), false)
  assert.equal(unseenRequest(notifications, "from-a-stranger"), false)
  assert.equal(unseenRequest(undefined, notice().id), false)
  const reminder = notice({ id: "s:reminder:2", requestId: "s", reminder: true, ts: 2 })
  assert.equal(unseenRequest({ items: [], requests: [reminder, seen] }, "s"), true)
})

test("lists the contacts' requests among the bell's entries by time, the bell's order kept", () => {
  const rows = listed({
    items: [
      item({ id: "new", ts: 50 }),
      item({ id: "running", ts: 10, pending: true }),
      item({ id: "old", ts: 20 }),
    ],
    requests: [notice({ id: "r40", ts: 40 }), notice({ id: "r5", ts: 5 })],
  })
  assert.deepEqual(
    rows.map((row) => (row.kind === "entry" ? row.item.id : row.notice.id)),
    ["new", "r40", "running", "old", "r5"],
  )
  assert.deepEqual(listed(undefined), [])
})

test("words a request with the name the person saved its sender under, else their tag", () => {
  const contacts: EngineContacts = {
    all: [
      { tag: "ada", name: "Ada", address: "0xa" },
      { tag: "bo", name: "bo", address: "0xb" },
    ],
    l1Wallets: [],
    recent: [],
    complete: true,
  }
  assert.deepEqual(requestWords(notice({ note: "Dinner" }), contacts), {
    title: "Money requested",
    description: "Ada requested $25.00 from you · Dinner",
  })
  assert.deepEqual(requestWords(notice({ tag: "bo", amount: "$4.50" }), contacts), {
    title: "Money requested",
    description: "@bo requested $4.50 from you",
  })
  assert.equal(
    requestWords(notice({ tag: "cleo" }), undefined).description,
    "@cleo requested $25.00 from you",
  )
  assert.deepEqual(requestWords(notice({ reminder: true, note: "Dinner" }), contacts), {
    title: "Reminder",
    description: "Ada sent a reminder for $25.00",
  })
  // The page matches a sender to the book whatever the case of their tag, and so does the row.
  assert.equal(
    requestWords(notice({ tag: "Ada" }), contacts).description,
    "Ada requested $25.00 from you",
  )
})

test("an entry opens the Activity row the web's bell opens, and none Activity doesn't list", () => {
  const HASH = `0x${"ab".repeat(32)}`
  const ADDRESS = `0x${"Cd".repeat(20)}`
  const base = { ts: 1, pending: false, title: "x", amount: "$5" }
  const tx = (hash: string) => ({ tx: { hash, url: `https://explorer/${hash}` } })
  const rows: ActivityItem[] = [
    {
      ...base,
      id: HASH,
      direction: "out",
      kind: "transfer",
      state: "success",
      counterparty: {},
      ...tx(HASH),
    },
    { ...base, id: ADDRESS, direction: "in", kind: "deposit", ...tx(`0x${"01".repeat(32)}`) },
    { ...base, id: `${ADDRESS}:2`, direction: "in", kind: "deposit" },
    { ...base, id: "w1", direction: "out", kind: "withdrawal", state: "failed", address: "0xe" },
    {
      ...base,
      id: "move:m1",
      direction: "out",
      kind: "savingsMove",
      move: "in",
      state: "done",
      savings: { title: "x", amount: "+$5" },
      ...tx(`0x${"0f".repeat(32)}`),
    },
    {
      ...base,
      id: "move:m2",
      direction: "in",
      kind: "savingsMove",
      move: "out",
      state: "moving",
      savings: { title: "x", amount: "-$5" },
      burn: "burn-of-m2",
    },
    { ...base, id: "r1", direction: "in", kind: "request", paid: false, link: true },
    {
      ...base,
      id: "r3",
      direction: "in",
      kind: "transfer",
      state: "success",
      counterparty: {},
      ...tx(`0x${"03".repeat(32)}`),
    },
  ]
  const opened = (opens: NotificationItem["opens"]) => openedRow(opens, rows)?.id
  // A hash in either case finds its transaction's row.
  assert.equal(opened({ tx: HASH.toUpperCase().replace("0X", "0x") }), HASH)
  // A deposit by its address in any case, and a later payment by its index.
  assert.equal(opened({ deposit: ADDRESS.toLowerCase() }), ADDRESS)
  assert.equal(opened({ deposit: `${ADDRESS.toLowerCase()}:2` }), `${ADDRESS}:2`)
  // A payment no longer listed apart is the address's own row now.
  assert.equal(opened({ deposit: `${ADDRESS.toLowerCase()}:7` }), ADDRESS)
  assert.equal(opened({ deposit: `0x${"99".repeat(20)}` }), undefined)
  // A withdrawal by its id, before its burn has a hash; a Savings move by its burn's id or hash.
  assert.equal(opened({ withdrawal: "w1" }), "w1")
  assert.equal(opened({ withdrawal: "burn-of-m2" }), "move:m2")
  assert.equal(opened({ withdrawal: "burn-of-m1", tx: `0x${"0F".repeat(32)}` }), "move:m1")
  assert.equal(opened({ withdrawal: "group-leg" }), undefined)
  // A request link by its id, or the receive that paid it.
  assert.equal(opened({ request: "r1" }), "r1")
  assert.equal(opened({ request: "r3" }), "r3")
  assert.equal(opened({ request: "r2" }), undefined)
  assert.equal(opened(undefined), undefined)
})

test("a tap opens the entry's row, else marks it read, and does nothing to a read one with no row or before Activity loads", () => {
  const row = withRow({
    id: "0xd",
    ts: 1,
    direction: "in",
    pending: false,
    title: "Deposit",
    amount: "+$10.12",
    kind: "deposit",
  })
  const loaded = { items: [row], complete: true }
  assert.deepEqual(entryTap(item({ opens: { deposit: "0xD" } }), loaded), { open: row })
  assert.deepEqual(entryTap(item({ read: true, opens: { deposit: "0xd" } }), loaded), { open: row })
  assert.equal(entryTap(item(), loaded), "read")
  assert.equal(entryTap(item({ opens: { deposit: "0xe" } }), loaded), "read")
  assert.equal(entryTap(item({ read: true }), loaded), undefined)
  // While Activity loads, a row it lists opens, an entry whose row it doesn't list yet waits, and
  // one that names no row turns read.
  const loading = { items: [row], complete: false }
  assert.deepEqual(entryTap(item({ opens: { deposit: "0xd" } }), loading), { open: row })
  assert.equal(entryTap(item({ opens: { deposit: "0xe" } }), loading), undefined)
  assert.equal(entryTap(item({ opens: { deposit: "0xd" } }), undefined), undefined)
  assert.equal(entryTap(item(), undefined), "read")
})

test("a payer's word that they paid a share opens the split's page when split bills are on, else only turns read", () => {
  const claim = { opens: { split: 3 } }
  assert.deepEqual(entryTap(item(claim), undefined, false, true), { split: 3 })
  assert.deepEqual(
    entryTap(item({ ...claim, read: true }), { items: [], complete: true }, false, true),
    { split: 3 },
  )
  assert.equal(entryTap(item(claim), undefined), "read")
  assert.equal(entryTap(item({ ...claim, read: true }), { items: [], complete: true }), undefined)
})

test("a key's add opens Account protection, read or not, whatever Activity lists", () => {
  const add = item({ title: "Your account is protected", opens: { protection: true } })
  for (const activity of [undefined, { items: [], complete: false }, { items: [], complete: true }])
    for (const read of [false, true])
      assert.equal(entryTap({ ...add, read }, activity, true), "protection")
})

test("without the multi-passkey flow, a key's add opens nothing and only turns read", () => {
  const add = item({ title: "Your account is protected", opens: { protection: true } })
  for (const activity of [undefined, { items: [], complete: true }]) {
    assert.equal(entryTap(add, activity), "read")
    assert.equal(entryTap({ ...add, read: true }, activity), undefined)
  }
})
