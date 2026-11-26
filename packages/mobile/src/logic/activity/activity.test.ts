import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { fill } from "../fill/fill.ts"
import { copy as days } from "../time/time.copy.ts"
import { copy } from "./activity.copy.ts"
import { expiryLabel, groupByDay, matches, rowView, sheetHead, sheetStatus } from "./activity.ts"

const BOB = `0x${"2e".repeat(32)}`
const FIVE = { atomic: "5000000000000000000", decimals: 18 }
const at = { id: "x", ts: 1, pending: false }

const transfer = (
  direction: "in" | "out",
  counterparty: Extract<ActivityItem, { kind: "transfer" }>["counterparty"],
  state: "pending" | "success" | "failed" = "success",
): ActivityItem => ({
  ...at,
  direction,
  pending: state === "pending",
  amount: FIVE,
  kind: "transfer",
  state,
  counterparty,
})

test("a transfer's row names its verified name, a sent-to address, else the web's fallback", () => {
  const cases: [ActivityItem, string, string][] = [
    [
      transfer("out", { tag: "bob", address: BOB }),
      fill(copy.counterparty.tag, { tag: "bob" }),
      "-$5.00",
    ],
    [transfer("out", { address: BOB }), "0x2e2e...2e2e2e", "-$5.00"],
    // An address the registry vouched for no name of reads as no one in particular.
    [transfer("in", { address: BOB }), copy.counterparty.unknownSender, "+$5.00"],
    [transfer("in", { faucet: true }), copy.counterparty.faucet, "+$5.00"],
  ]
  for (const [item, title, amount] of cases) {
    const row = rowView(item)
    const word = item.direction === "in" ? copy.title.received : copy.title.sent
    assert.deepEqual(
      [row.counterparty, row.amount, row.status],
      [title, amount, { label: word, tone: "paid" }],
    )
    assert.deepEqual(row.avatar, { name: title })
    assert.deepEqual(
      row.mark,
      item.direction === "in"
        ? { icon: "arrow-down-left", tone: "credit" }
        : { icon: "arrow-up-right", tone: "debit" },
    )
  }
})

test("a pending or failed transfer carries its badge, and a pending one the clock", () => {
  const pending = rowView(transfer("out", { tag: "bob" }, "pending"))
  assert.deepEqual(pending.status, { label: copy.status.sending, tone: "pending" })
  const coming = rowView(transfer("in", { tag: "bob" }, "pending"))
  assert.deepEqual(coming.status, { label: copy.status.receiving, tone: "pending" })
  assert.deepEqual(pending.avatar, { icon: "clock-outline" })
  assert.deepEqual(pending.mark, { icon: "arrow-up-right", tone: "pending" })
  const failed = rowView(transfer("out", { tag: "bob" }, "failed"))
  assert.deepEqual(failed.status, { label: copy.status.failed, tone: "failed" })
  assert.deepEqual(failed.mark, { icon: "arrow-up-right", tone: "failed" })
})

test("a deposit credits its net, and shows a gross that may never reach the balance unsigned", () => {
  const deposit = (over: Partial<Extract<ActivityItem, { kind: "deposit" }>>): ActivityItem => ({
    ...at,
    direction: "in",
    kind: "deposit",
    ...over,
  })
  assert.equal(rowView(deposit({ amount: FIVE })).amount, "+$5.00")
  assert.equal(
    rowView(deposit({ amount: FIVE, gross: true, label: "Deposit failed" })).amount,
    "$5.00",
  )
  assert.equal(
    rowView(deposit({ pending: true, label: "Receiving" })).amount,
    copy.amount.detecting,
  )
  assert.deepEqual(rowView(deposit({ label: "Receiving" })).status, {
    label: "Receiving",
    tone: "pending",
  })
})

test("the filters split sent from received, and pending from the rest", () => {
  const items = [transfer("out", { tag: "bob" }), transfer("in", { tag: "bob" }, "pending")]
  const shown = (filter: Parameters<typeof matches>[1]) =>
    items.filter((item) => matches(item, filter)).map((item) => item.direction)
  assert.deepEqual(shown("All"), ["out", "in"])
  assert.deepEqual(shown("Sent"), ["out"])
  assert.deepEqual(shown("Received"), ["in"])
  assert.deepEqual(shown("Pending"), ["in"])
})

test("a sheet names a settled transfer as done and an unsettled one by its action", () => {
  assert.deepEqual(sheetHead(transfer("out", { tag: "bob" })), {
    title: copy.title.sent,
    subtitle: fill(copy.subtitle, { tag: "bob" }),
  })
  assert.equal(sheetHead(transfer("in", { tag: "bob" }, "pending")).title, copy.type.receive)
  const link: ActivityItem = {
    ...at,
    direction: "out",
    amount: FIVE,
    kind: "paylink",
    state: "success",
    created: true,
    title: "Sent via paylink",
    label: "Unclaimed",
  }
  assert.deepEqual(sheetHead(link), { title: copy.linkTitle.sent })
  assert.deepEqual(sheetStatus(link), { label: "Unclaimed", tone: "awaitingClaim" })
  assert.deepEqual(sheetStatus(transfer("in", { tag: "bob" })), {
    label: copy.status.completed,
    tone: "paid",
  })
})

test("a link's expiry counts the days left, rounding up", () => {
  const now = 1_000_000_000_000
  const sec = now / 1000
  assert.equal(expiryLabel(undefined, now), copy.expiry.none)
  assert.equal(expiryLabel(sec - 1, now), copy.expiry.expired)
  assert.equal(expiryLabel(sec + 3600, now), fill(copy.expiry.day, { days: "1" }))
  assert.equal(expiryLabel(sec + 86_400 * 29 + 1, now), fill(copy.expiry.days, { days: "30" }))
})

test("the Activity page groups items under their day, in the order it was given them", () => {
  const now = new Date(2026, 2, 5, 12).getTime()
  const at = (id: string, ts: number): ActivityItem => ({
    ...transfer("out", { tag: "bob" }),
    id,
    ts,
  })
  const groups = groupByDay(
    [
      at("a", now - 1000),
      at("b", now - 2 * 3_600_000),
      at("c", new Date(2026, 2, 3, 9).getTime()),
      at("d", new Date(2025, 2, 3, 9).getTime()),
    ],
    now,
  )
  assert.deepEqual(
    groups.map(([label, items]) => [label, items.map(({ id }) => id)]),
    [
      [days.today, ["a", "b"]],
      [`03 ${days.months[2]}`, ["c"]],
      [`03 ${days.months[2]} 2025`, ["d"]],
    ],
  )
})

test("a request link reads unpaid until paid, and only a paid one counts as received", () => {
  const request = (paid: boolean): ActivityItem => ({
    ...at,
    direction: "in",
    pending: !paid,
    amount: FIVE,
    kind: "request",
    paid,
  })
  const cases: [ActivityItem, string, string, boolean][] = [
    [request(false), copy.status.unpaid, "request", false],
    [request(true), copy.status.paid, "paid", true],
  ]
  for (const [item, label, tone, received] of cases) {
    const row = rowView(item)
    assert.equal(row.counterparty, copy.counterparty.requestLink)
    assert.equal(row.amount, "+$5.00")
    assert.deepEqual(row.status, { label, tone })
    assert.deepEqual(sheetStatus(item), { label, tone })
    assert.equal(sheetHead(item).title, copy.counterparty.requestLink)
    assert.equal(matches(item, "Received"), received)
    assert.equal(matches(item, "Sent"), false)
  }
})
