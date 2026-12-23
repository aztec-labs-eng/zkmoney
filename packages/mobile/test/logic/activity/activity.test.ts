import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  ActivityItem,
  EngineActivity,
  SavingsMoveState,
} from "@obsidion/mobile-engine/protocol"
import { fill } from "../../../src/logic/fill/fill.ts"
import { copy as days } from "../../../src/logic/time/time.copy.ts"
import { rowTime } from "../../../src/logic/time/time.ts"
import { copy } from "../../../src/logic/activity/activity.copy.ts"
import {
  activityGroups,
  ARRIVAL_SLACK_MS,
  arrivalsAfter,
  expiryLabel,
  figure,
  type RowView,
  groupByDay,
  matches,
  openPaylink,
  openRequestLink,
  returnsFromBackground,
  rowView,
  rowWhen,
  savingsRowView,
  sheetHead,
  sheetStatus,
  signedFigure,
} from "../../../src/logic/activity/activity.ts"

const at = { id: "x", ts: 1, pending: false, title: "@bob" }

type SavingsMove = Extract<ActivityItem, { kind: "savingsMove" }>

const transfer = (
  direction: "in" | "out",
  counterparty: Extract<ActivityItem, { kind: "transfer" }>["counterparty"],
  state: "pending" | "success" | "failed" = "success",
): ActivityItem => ({
  ...at,
  direction,
  pending: state === "pending",
  amount: direction === "in" ? "+$5.00" : "-$5.00",
  kind: "transfer",
  state,
  counterparty,
})

test("a settled transfer reads as done, its disc colored by which way the funds moved", () => {
  for (const direction of ["in", "out"] as const) {
    const row = rowView(transfer(direction, { tag: "bob" }))
    const word = direction === "in" ? copy.title.received : copy.title.sent
    assert.deepEqual(row.status, { label: word, tone: "paid" })
    assert.deepEqual(row.avatar, { name: "@bob" })
    assert.deepEqual(
      row.mark,
      direction === "in"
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

test("a deposit's badge draws the tone of the web's label, and a sentence drops the sign", () => {
  const deposit: ActivityItem = {
    ...at,
    direction: "in",
    kind: "deposit",
    amount: "+$5",
    label: "Receiving",
  }
  assert.deepEqual(rowView(deposit).status, { label: "Receiving", tone: "pending" })
  assert.equal(signedFigure(deposit), "+$5")
  assert.equal(figure(deposit), "$5")
})

test("a row's and a sheet's figure show the way the item's money moves the balance", () => {
  const out = transfer("out", { tag: "bob" })
  const link = (label: string, created = true): ActivityItem => ({
    ...at,
    direction: created ? "out" : "in",
    amount: created ? "-$20.00" : "+$20.00",
    kind: "paylink",
    state: "success",
    created,
    label,
  })
  const request = (paid: boolean): ActivityItem => ({
    ...at,
    direction: "in",
    amount: "+$45.00",
    kind: "request",
    paid,
    link: true,
    label: paid ? "Paid" : "Unpaid",
  })
  const withdrawal = (state: "pending" | "success" | "failed", label?: string): ActivityItem => ({
    ...at,
    direction: "out",
    amount: "-$30.00",
    kind: "withdrawal",
    state,
    address: `0x${"ab".repeat(20)}`,
    ...(label && { label }),
  })
  const move = (
    kind: "in" | "out" | "switch",
    amount: string,
    state: "moving" | "failed" = "moving",
  ): ActivityItem => ({
    ...at,
    direction: kind === "out" ? "in" : "out",
    amount,
    kind: "savingsMove",
    move: kind,
    state,
    savings: { title: "Savings", amount },
  })
  const cases: [what: string, item: ActivityItem, shown: string][] = [
    ["a send takes from it", out, "-$5.00"],
    ["a payment from someone adds to it", transfer("in", { tag: "bob" }), "+$5.00"],
    [
      "a send on its way already takes from it",
      transfer("out", { tag: "bob" }, "pending"),
      "-$5.00",
    ],
    [
      "a payment on its way already adds to it",
      transfer("in", { tag: "bob" }, "pending"),
      "+$5.00",
    ],
    ["a failed send keeps its minus", transfer("out", { tag: "bob" }, "failed"), "-$5.00"],
    ["a failed payment in keeps its plus", transfer("in", { tag: "bob" }, "failed"), "+$5.00"],
    ["a paylink waiting to be claimed took its money", link("Unclaimed"), "-$20.00"],
    ["a claimed paylink took its money", link("Claimed"), "-$20.00"],
    ["a cancelled paylink keeps its minus", link("Cancelled"), "-$20.00"],
    ["a reclaimed paylink keeps its minus", link("Reclaimed"), "-$20.00"],
    ["an expired paylink keeps its minus", link("Expired"), "-$20.00"],
    ["a paylink the account claimed adds to it", link("Claimed", false), "+$20.00"],
    ["an unpaid request asks for money in", request(false), "+$45.00"],
    ["a paid request link adds to it", request(true), "+$45.00"],
    ["a withdrawal takes from it", withdrawal("success"), "-$30.00"],
    ["a withdrawal on its way takes from it", withdrawal("pending", "Releasing"), "-$30.00"],
    ["a recovered withdrawal keeps its minus", withdrawal("failed", "Recovered"), "-$30.00"],
    ["a move to Savings takes from it", move("in", "-$10.00"), "-$10.00"],
    ["a failed move to Savings keeps its minus", move("in", "-$10.00", "failed"), "-$10.00"],
    ["a move back from Savings adds to it", move("out", "+$10.00"), "+$10.00"],
    ["a switch between two vaults leaves it as it is", move("switch", "$3.00"), "$3.00"],
  ]
  for (const [what, item, shown] of cases) {
    assert.equal(rowView(item).amount, shown, what)
    assert.equal(signedFigure(item), shown, what)
  }
})

test("a move between the wallet and Savings reads in the page's words, under its own title", () => {
  const item: ActivityItem = {
    ...at,
    title: "To Savings (USDS)",
    direction: "out",
    amount: "-$10.00",
    label: "Failed",
    kind: "savingsMove",
    move: "in",
    state: "failed",
    savings: { title: "Savings (USDS)", amount: "+$9.50" },
  }
  const row = rowView(item)
  assert.equal(row.counterparty, "To Savings (USDS)")
  assert.deepEqual(row.status, { label: "Failed", tone: "failed" })
  assert.deepEqual(row.mark, { icon: "arrow-up-right", tone: "failed" })
  assert.deepEqual(sheetHead(item), { title: "To Savings (USDS)" })
  const sky = { id: "sky", name: "Sky Savings Rate", open: true, terms: [] }
  const route: [Partial<SavingsMove>, string | undefined][] = [
    [{ vault: "sky" }, fill(copy.route.in, { vault: sky.name })],
    [{ vault: "sky", move: "out" }, fill(copy.route.out, { vault: sky.name })],
    [{ vault: "sky", move: "switch" }, undefined],
    [{ vault: "gone" }, undefined],
  ]
  for (const [over, subtitle] of route) {
    const head = sheetHead({ ...item, ...over } as SavingsMove, [sky])
    assert.deepEqual(head, { title: "To Savings (USDS)", ...(subtitle && { subtitle }) }, subtitle)
  }
  for (const label of ["Moving to Savings", "Moving to Main Account", "Switching", "Delayed"]) {
    const moving = rowView({ ...item, pending: true, state: "moving", label })
    assert.deepEqual(moving.status, { label, tone: "pending" }, label)
    assert.deepEqual(moving.mark, { icon: "arrow-up-right", tone: "pending" }, label)
  }
})

test("a move's row reads its state as Paper draws it: Moved once landed, a clock while late, a warning while stuck", () => {
  const move = (state: SavingsMoveState, label?: string): SavingsMove => ({
    ...at,
    title: "To Savings (USDS)",
    direction: "out",
    pending: state === "moving" || state === "delayed",
    amount: "-$10.00",
    ...(label && { label }),
    kind: "savingsMove",
    move: "in",
    state,
    savings: { title: "Savings (USDS)", amount: "+$9.50" },
  })
  const cases: [
    SavingsMoveState,
    string | undefined,
    RowView["status"],
    RowView["mark"],
    boolean,
  ][] = [
    [
      "done",
      undefined,
      { label: "Moved", tone: "paid" },
      { icon: "arrow-up-right", tone: "debit" },
      false,
    ],
    [
      "delayed",
      "Delayed",
      { label: "Delayed", tone: "pending" },
      { icon: "arrow-up-right", tone: "pending", badge: "clock" },
      false,
    ],
    [
      "failed",
      "Failed",
      { label: "Failed", tone: "failed" },
      { icon: "arrow-up-right", tone: "failed" },
      true,
    ],
    [
      "stranded",
      "Needs recovery",
      { label: "Needs recovery", tone: "failed" },
      { icon: "arrow-up-right", tone: "failed", badge: "alert" },
      false,
    ],
  ]
  for (const [state, label, status, mark, struck] of cases) {
    const row = rowView(move(state, label))
    assert.deepEqual(row.status, status, state)
    assert.deepEqual(row.mark, mark, state)
    assert.equal(row.struck ?? row.mark.tone === "failed", struck, state)
    assert.deepEqual(row.avatar, { icon: "arrow-up-right" }, state)
  }
})

test("a moving move's row counts its time left where other rows show their time", () => {
  const now = Date.UTC(2026, 11, 8, 12)
  const move: SavingsMove = {
    ...at,
    ts: now - 60_000,
    title: "To Savings (USDS)",
    direction: "out",
    pending: true,
    amount: "-$10.00",
    kind: "savingsMove",
    move: "in",
    state: "moving",
    eta: "About 32 min left",
    savings: { title: "Savings (USDS)", amount: "+$10.00" },
  }
  assert.equal(rowWhen(move, now), "About 32 min left")
  assert.equal(rowWhen({ ...move, eta: undefined }, now), rowTime(move.ts, now))
  assert.equal(rowWhen({ ...move, state: "delayed" }, now), rowTime(move.ts, now))
})

test("a move's row on Savings' page takes Savings' side: its title, its figure and its direction", () => {
  const move = (kind: "in" | "out", state: SavingsMoveState): SavingsMove => ({
    ...at,
    title: kind === "in" ? "To Savings (USDS)" : "From Savings (USDS)",
    direction: kind === "in" ? "out" : "in",
    amount: kind === "in" ? "-$10.00" : "+$9.90",
    kind: "savingsMove",
    move: kind,
    state,
    savings:
      kind === "in"
        ? { title: "Savings (USDS)", amount: "+$10.00" }
        : { title: "To Main Account", amount: "-$10.00" },
  })
  const landedIn = savingsRowView(move("in", "done"))
  assert.equal(landedIn.counterparty, "Savings (USDS)")
  assert.equal(landedIn.amount, "+$10.00")
  assert.deepEqual(landedIn.mark, { icon: "arrow-down-left", tone: "credit" })
  const landedOut = savingsRowView(move("out", "done"))
  assert.equal(landedOut.counterparty, "To Main Account")
  assert.equal(landedOut.amount, "-$10.00")
  assert.deepEqual(landedOut.mark, { icon: "arrow-up-right", tone: "debit" })
  assert.deepEqual(savingsRowView({ ...move("in", "failed"), label: "Failed" }).mark, {
    icon: "arrow-down-left",
    tone: "failed",
  })
})

test("a deposit shows money in, before and after the page knows its net", () => {
  const deposit = (amount: string, label?: string): ActivityItem => ({
    ...at,
    direction: "in",
    kind: "deposit",
    amount,
    ...(label && { label }),
  })
  assert.equal(signedFigure(deposit("+$4.50", "Crediting")), "+$4.50")
  assert.equal(signedFigure(deposit("$5.00", "Awaiting funds")), "+$5.00")
  assert.equal(signedFigure(deposit("$5.00", "Refunded")), "+$5.00")
  assert.equal(signedFigure(deposit("0.5 ETH", "Receiving")), "+0.5 ETH")
  assert.equal(signedFigure(deposit("Detecting…")), "Detecting…")
})

test("a deposit that registered the tag reads Registration", () => {
  const registered: ActivityItem = {
    ...at,
    title: "@ada",
    direction: "in",
    amount: "+$22.50",
    kind: "deposit",
    tag: "ada",
  }
  assert.deepEqual(rowView(registered).status, { label: copy.registration, tone: "paid" })
  assert.deepEqual(sheetHead(registered), { title: "@ada", subtitle: copy.registration })
  // Its own state shows while it has one.
  const crediting = rowView({ ...registered, pending: true, label: "Crediting" })
  assert.deepEqual(crediting.status, { label: "Crediting", tone: "pending" })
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

test("Failed holds what failed or reads as failed, and Savings the moves to and from Savings", () => {
  const items: ActivityItem[] = [
    { ...transfer("out", { tag: "bob" }, "failed"), id: "failed" },
    {
      ...at,
      id: "expired",
      direction: "out",
      amount: "-$20.00",
      kind: "paylink",
      state: "success",
      created: true,
      label: "Expired",
    },
    { ...transfer("out", { tag: "bob" }), id: "sent" },
    {
      ...at,
      id: "move",
      direction: "out",
      amount: "-$9.00",
      kind: "savingsMove",
      move: "in",
      state: "moving",
      savings: { title: "Savings", amount: "+$9.00" },
    },
  ]
  const shown = (filter: Parameters<typeof matches>[1]) =>
    items.filter((item) => matches(item, filter)).map(({ id }) => id)
  assert.deepEqual(shown("Failed"), ["failed", "expired"])
  assert.deepEqual(shown("Savings"), ["move"])
})

test("the open paylinks are the ones this account made that can still be claimed or taken back", () => {
  const paylink = (id: string, fields: Partial<Extract<ActivityItem, { kind: "paylink" }>>) =>
    ({
      ...at,
      id,
      direction: "out",
      amount: "-$20.00",
      kind: "paylink",
      state: "success",
      created: true,
      ...fields,
    } as ActivityItem)
  const items = [
    paylink("shared", { url: "https://zk.money/paylink#x" }),
    paylink("cancellable", { cancellable: true }),
    paylink("sending", { state: "pending", pending: true, url: "https://zk.money/paylink#y" }),
    paylink("claimed", {}),
    paylink("failed", { state: "failed", url: "https://zk.money/paylink#z" }),
    paylink("claimed by me", { created: false, direction: "in", url: "https://zk.money/p#w" }),
    transfer("out", { tag: "bob" }),
  ]
  const open = items.filter(openPaylink).map(({ id }) => id)
  assert.deepEqual(open, ["shared", "cancellable", "sending"])
  const pending = items.filter((item) => matches(item, "Pending")).map(({ id }) => id)
  assert.deepEqual(pending, ["shared", "cancellable", "sending"])
})

test("Pending lists the open paylinks first, in a group of their own, then money on its way by day", () => {
  const now = new Date(2026, 2, 5, 12).getTime()
  const older = new Date(2026, 2, 3, 9).getTime()
  const items: ActivityItem[] = [
    { ...transfer("in", { tag: "bob" }, "pending"), id: "receiving", ts: now - 1000 },
    { ...transfer("out", { tag: "bob" }), id: "sent", ts: now - 2000 },
    {
      ...at,
      id: "link",
      ts: older,
      direction: "out",
      amount: "-$20.00",
      kind: "paylink",
      state: "success",
      created: true,
      url: "https://zk.money/paylink#x",
    },
  ]
  const shown = (filter: Parameters<typeof matches>[1], limit: number) =>
    activityGroups(items, filter, limit, now).map(([label, rows]) => [
      label,
      rows.map(({ id }) => id),
    ])
  assert.deepEqual(shown("Pending", 50), [
    [copy.openPaylinks, ["link"]],
    [days.today, ["receiving"]],
  ])
  assert.deepEqual(shown("Pending", 1), [[copy.openPaylinks, ["link"]]])
  assert.deepEqual(shown("All", 50), [
    [days.today, ["receiving", "sent"]],
    [`3${days.suffixes[3]} ${days.months[2]}`, ["link"]],
  ])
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
    amount: "-$5.00",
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
      [`3${days.suffixes[3]} ${days.months[2]}`, ["c"]],
      [`3${days.suffixes[3]} ${days.months[2]} 2025`, ["d"]],
    ],
  )
})

test("a request's badge reads as waiting until paid or failed, and only a paid one counts as received", () => {
  const request = (
    paid: boolean,
    label: string,
    fields: Pick<Extract<ActivityItem, { kind: "request" }>, "detected" | "post"> = {},
  ): ActivityItem => ({
    ...at,
    direction: "in",
    pending: !paid,
    amount: "+$5.00",
    label,
    kind: "request",
    paid,
    link: true,
    ...fields,
  })
  const cases: [ActivityItem, string, boolean][] = [
    [request(false, "Unpaid"), "request", false],
    [request(false, "Payment detected", { detected: true }), "pending", false],
    [request(false, "Sending…", { post: "sending" }), "pending", false],
    [request(false, "Failed", { post: "failed" }), "failed", false],
    [request(true, "Paid"), "paid", true],
  ]
  for (const [item, tone, received] of cases) {
    assert.deepEqual(rowView(item).status, { label: item.label, tone })
    assert.deepEqual(sheetStatus(item), { label: item.label, tone })
    assert.equal(matches(item, "Received"), received)
    assert.equal(matches(item, "Sent"), false)
  }
})

test("only an open request link with no payment seen can be cancelled from its sheet", () => {
  const request = (fields: { paid: boolean; link: boolean; detected?: true }): ActivityItem => ({
    ...at,
    direction: "in",
    pending: !fields.paid,
    amount: "+$5.00",
    label: "Unpaid",
    kind: "request",
    ...fields,
  })
  assert.deepEqual(
    [
      request({ paid: false, link: true }),
      request({ paid: false, link: true, detected: true }),
      request({ paid: true, link: true }),
      request({ paid: false, link: false }),
      transfer("in", { tag: "bob" }),
    ].map(openRequestLink),
    [true, false, false, false, false],
  )
})

test("a request sent to a contact shows their name and owes you, and counts neither way", () => {
  const item: ActivityItem = {
    ...at,
    title: "Alice",
    direction: "in",
    pending: true,
    amount: "+$5.00",
    label: "Owes you",
    kind: "request",
    paid: false,
    link: false,
  }
  const row = rowView(item)
  assert.equal(row.status?.tone, "request")
  assert.deepEqual(row.avatar, { name: "Alice" })
  assert.deepEqual(row.mark, { icon: "arrow-down-left", tone: "pending" })
  assert.equal(matches(item, "Received"), false)
  assert.equal(matches(item, "Sent"), false)
})

test("a request's badge takes its color from its fields: paid, its payment seen, or still owed", () => {
  const tone = (fields: { paid: boolean; detected?: true }) =>
    rowView({
      ...at,
      title: "Request link",
      direction: "in",
      pending: !fields.paid,
      amount: "+$5.00",
      label: "Any words",
      kind: "request",
      link: true,
      ...fields,
    }).status?.tone
  assert.deepEqual(
    [tone({ paid: true }), tone({ paid: false, detected: true }), tone({ paid: false })],
    ["paid", "pending", "request"],
  )
})

const NOW = 1_800_000_000_000

/** A settled transfer in, its block dated `ts`. */
const into = (id: string, hash = id, ts = NOW): ActivityItem => ({
  ...transfer("in", { tag: "bob" }),
  id,
  ts,
  tx: { hash, url: "" },
})
const read = (items: ActivityItem[], complete = true): EngineActivity => ({ items, complete })

test("money received plays once a batch, for transfers that arrive after the page's first complete read", () => {
  const since = NOW - 60_000
  const start = { batches: 0 }
  // Until the page's first complete read nothing counts, and what that read lists arrived before.
  assert.equal(arrivalsAfter(start, undefined, since), start)
  assert.equal(arrivalsAfter(start, read([into("a")], false), since), start)
  const listed = arrivalsAfter(start, read([into("a")]), since)
  assert.equal(listed.batches, 0)
  assert.equal(arrivalsAfter(listed, read([into("a")]), since), listed)
  // Two that arrive in one read are one batch.
  const two = arrivalsAfter(listed, read([into("c"), into("b"), into("a")]), since)
  assert.equal(two.batches, 1)
  // A paid request link that turns into the transfer that paid it is the same transaction.
  assert.equal(arrivalsAfter(two, read([into("request-1", "b"), into("c"), into("a")]), since), two)
  // The next one is a batch of its own.
  const three = arrivalsAfter(two, read([into("d"), into("c"), into("a")]), since)
  assert.equal(three.batches, 2)
  // One that left the list as another arrived, and comes back as a dropped block settles again, played already.
  assert.equal(
    arrivalsAfter(three, read([into("d"), into("c"), into("b"), into("a")]), since),
    three,
  )
})

test("money received stays silent for a transfer whose block is older than when Wallet started watching", () => {
  const since = NOW
  const listed = arrivalsAfter({ batches: 0 }, read([into("a")]), since)
  // The first scan after a launch or a return files what arrived while the app was away.
  const away = arrivalsAfter(
    listed,
    read([into("b", "b", since - ARRIVAL_SLACK_MS - 1), into("a")]),
    since,
  )
  assert.equal(away.batches, 0)
  assert.equal(away.seen?.has("b"), true)
  // A block dated a little before, by its slot's start or the phone's clock, still arrived now.
  const now = arrivalsAfter(
    away,
    read([into("c", "c", since - ARRIVAL_SLACK_MS), into("a")]),
    since,
  )
  assert.equal(now.batches, 1)
  // After a return to the front, Wallet watches from then: what the scan files from before is old.
  const back = since + 3_600_000
  const resumed = arrivalsAfter(now, read([into("d", "d", since + 60_000), into("a")]), back)
  assert.equal(resumed.batches, 1)
  assert.equal(resumed.seen?.has("d"), true)
})

test("money received counts only settled transfers in, which nothing the person did started", () => {
  const listed = arrivalsAfter({ batches: 0 }, read([]), NOW)
  const none: ActivityItem[] = [
    { ...transfer("out", { tag: "bob" }), id: "sent", ts: NOW },
    { ...transfer("in", { tag: "bob" }, "pending"), id: "coming", ts: NOW },
    { ...transfer("in", { tag: "bob" }, "failed"), id: "failed", ts: NOW },
    {
      ...at,
      id: "claimed",
      ts: NOW,
      direction: "in",
      amount: "+$5.00",
      kind: "paylink",
      state: "success",
      created: false,
    },
    { ...at, id: "deposit", ts: NOW, direction: "in", amount: "+$5.00", kind: "deposit" },
    {
      ...at,
      id: "request",
      ts: NOW,
      direction: "in",
      amount: "$5.00",
      kind: "request",
      paid: true,
      link: true,
    },
  ]
  for (const item of none) assert.equal(arrivalsAfter(listed, read([item]), NOW), listed, item.id)
})

test("money received starts over after a read that is not complete, such as a scan rebuilding history", () => {
  const since = NOW - 60_000
  const once = arrivalsAfter(
    arrivalsAfter({ batches: 0 }, read([]), since),
    read([into("a")]),
    since,
  )
  assert.equal(once.batches, 1)
  const rebuilding = arrivalsAfter(once, read([into("a")], false), since)
  // What the scan found plays nothing, and the count never goes back to an old key.
  const back = arrivalsAfter(rebuilding, read([into("b"), into("a")]), since)
  assert.equal(back.batches, 1)
  assert.equal(arrivalsAfter(back, read([into("c"), into("b"), into("a")]), since).batches, 2)
})

test("Wallet watches again after a return from the background, also through iOS's inactive", () => {
  const states = (current: string, ...next: string[]) => {
    const returned = returnsFromBackground(current)
    return next.map(returned)
  }
  assert.deepEqual(states("active", "background", "active"), [false, true])
  assert.deepEqual(states("active", "background", "inactive", "active"), [false, false, true])
  // A Face ID prompt or Control Center goes inactive and back without leaving the front.
  assert.deepEqual(states("active", "inactive", "active"), [false, false])
  assert.deepEqual(states("background", "active", "inactive", "active"), [true, false, false])
})

test("a bridged withdrawal shows Bridging as pending and keeps its amount whole when it needs recovery", () => {
  const base = {
    ...at,
    direction: "out" as const,
    amount: "-$30.00",
    kind: "withdrawal" as const,
    address: `0x${"ab".repeat(20)}`,
    network: "Base",
  }
  const bridging = rowView({ ...base, state: "pending", pending: true, label: "Bridging" })
  assert.deepEqual(bridging.status, { label: "Bridging", tone: "pending" })
  assert.equal(bridging.mark.tone, "pending")
  const recoverable = rowView({ ...base, state: "failed", label: "Needs recovery" })
  assert.deepEqual(recoverable.status, { label: "Needs recovery", tone: "failed" })
  assert.equal(recoverable.struck, false)
  const failed = rowView({ ...base, state: "failed", label: "Failed" })
  assert.equal(failed.struck, undefined)
})

test("a split waits for its payers: it lists under Pending, and as funds moved neither way", () => {
  const split: ActivityItem = {
    ...at,
    kind: "split",
    direction: "in",
    title: "Dinner",
    amount: "$62.00",
    pending: true,
    index: 0,
    count: 3,
    paidCount: 1,
  }
  assert.equal(matches(split, "Received"), false)
  assert.equal(matches(split, "Pending"), true)
  assert.equal(matches(split, "Failed"), false)
  assert.equal(rowView(split).counterparty, "Dinner")
  assert.equal(rowView(split).amount, "$62.00")
})
