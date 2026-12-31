import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  ActivityEntry,
  ActivityItem,
  ActivityRowWords,
  EngineActivity,
} from "@obsidion/mobile-engine/protocol"
import {
  filterTest,
  NO_FILTERS,
  type ActivityFilters,
} from "../../../../wallet-features/src/activity/activityFilters.ts"
import { fill } from "../../../src/logic/fill/fill.ts"
import { copy as days } from "../../../src/logic/time/time.copy.ts"
import { rowDate } from "../../../src/logic/time/time.ts"
import { copy } from "../../../src/logic/activity/activity.copy.ts"
import {
  ARRIVAL_SLACK_MS,
  arrivalsAfter,
  expiryLabel,
  figure,
  filteredItems,
  groupByDay,
  itemMark,
  matches,
  openItems,
  openRequestLink,
  returnsFromBackground,
  rowView,
  settledItems,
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

test("a row says what the page words, its time by the hour under its day and with the day elsewhere", () => {
  const now = new Date(2026, 2, 5, 12).getTime()
  const item = { ...transfer("out", { tag: "bob" }), ts: new Date(2026, 2, 4, 9, 5).getTime() }
  const words: ActivityRowWords = {
    title: "USDS vault",
    lead: "Moved from Wallet",
    timed: true,
    amount: "$10.00",
    tone: "out",
    icon: "arrow-up-right",
    coin: "USDS",
  }
  const shown = {
    counterparty: words.title,
    detail: words.lead,
    timestamp: "09:05",
    amount: words.amount,
    tone: words.tone,
    icon: words.icon,
    coin: words.coin,
  }
  assert.deepEqual(rowView(item, words, now, false), shown)
  assert.deepEqual(rowView(item, words, now, true), { ...shown, timestamp: rowDate(item.ts, now) })
  const badge = { state: "progress", label: "In progress" } as const
  const moving = rowView(item, { ...words, timed: false, badge }, now, true)
  assert.deepEqual(moving, { ...shown, timestamp: "", badge })
})

test("a sheet's mark is whoever the funds moved with, a clock while a transfer runs, else the item's glyph", () => {
  assert.deepEqual(itemMark(transfer("out", { tag: "bob" })), { name: "@bob" })
  assert.deepEqual(itemMark(transfer("out", { tag: "bob" }, "pending")), { icon: "clock-outline" })
  const request = (link: boolean): ActivityItem => ({
    ...at,
    title: "Alice",
    direction: "in",
    amount: "+$5.00",
    kind: "request",
    paid: false,
    link,
  })
  assert.deepEqual(itemMark(request(true)), { icon: "link" })
  assert.deepEqual(itemMark(request(false)), { name: "Alice" })
  const move = (direction: "in" | "out"): SavingsMove => ({
    ...at,
    direction,
    amount: "$10.00",
    kind: "savingsMove",
    move: direction === "in" ? "out" : "in",
    state: "done",
    savings: { title: "Savings", amount: "$10.00" },
  })
  assert.deepEqual(itemMark(move("in")), { icon: "arrow-down-left" })
  assert.deepEqual(itemMark(move("out")), { icon: "arrow-up-right" })
})

test("a deposit's badge draws the tone of the web's label, and a sentence drops the sign", () => {
  const deposit: ActivityItem = {
    ...at,
    direction: "in",
    kind: "deposit",
    amount: "+$5",
    label: "Receiving",
  }
  assert.deepEqual(sheetStatus(deposit), { label: "Receiving", tone: "pending" })
  assert.equal(signedFigure(deposit), "+$5")
  assert.equal(figure(deposit), "$5")
})

test("a sheet's figure shows the way the item's money moves the balance", () => {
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
  assert.deepEqual(sheetStatus(item), { label: "Failed", tone: "failed" })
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
    const moving = sheetStatus({ ...item, pending: true, state: "moving", label })
    assert.deepEqual(moving, { label, tone: "pending" }, label)
  }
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
  assert.deepEqual(sheetHead(registered), { title: "@ada", subtitle: copy.registration })
  // Its own state shows while it has one.
  const crediting = sheetStatus({ ...registered, pending: true, label: "Crediting" })
  assert.deepEqual(crediting, { label: "Crediting", tone: "pending" })
})

test("a state's word finds what was sent, received, is on its way or failed", () => {
  const items: ActivityItem[] = [
    { ...transfer("out", { tag: "bob" }), id: "sent" },
    { ...transfer("in", { tag: "bob" }, "pending"), id: "receiving" },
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
  ]
  const found = (state: Parameters<typeof matches>[1]) =>
    items.filter((item) => matches(item, state)).map(({ id }) => id)
  assert.deepEqual(found("sent"), ["sent", "failed", "expired"])
  assert.deepEqual(found("received"), ["receiving"])
  assert.deepEqual(found("pending"), ["receiving"])
  assert.deepEqual(found("failed"), ["failed", "expired"])
})

test("Activity lists what settled, and an open request or paylink only on its own page", () => {
  const entry = (id: string, listedOn?: ActivityEntry["listedOn"]): ActivityEntry => ({
    ...transfer("out", { tag: "bob" }),
    id,
    row: { title: "", lead: "", timed: true, amount: "", tone: "out", icon: "link" },
    filed: { type: "sent", status: "completed" },
    ...(listedOn && { listedOn }),
  })
  const activity = {
    items: [
      entry("unpaid", "requests"),
      entry("sent"),
      entry("unclaimed", "paylinks"),
      entry("claiming", "nowhere"),
      entry("claimed"),
    ],
    complete: true,
  }
  const ids = (items: ActivityEntry[]) => items.map(({ id }) => id)
  assert.deepEqual(ids(settledItems(activity)), ["sent", "claimed"])
  assert.deepEqual(ids(openItems(activity, "requests")), ["unpaid"])
  assert.deepEqual(ids(openItems(activity, "paylinks")), ["unclaimed"])
  assert.deepEqual([settledItems(undefined), openItems(undefined, "requests")], [[], []])
})

test("the filters list what the web's would: by account, vault, type, status and date, and nothing unsettled", () => {
  const now = new Date(2026, 2, 5, 12).getTime()
  const day = (date: number) => new Date(2026, 2, date, 9).getTime()
  const entry = (
    id: string,
    ts: number,
    filed: ActivityEntry["filed"],
    listedOn?: ActivityEntry["listedOn"],
  ): ActivityEntry => ({
    ...transfer("out", { tag: "bob" }),
    id,
    ts,
    row: { title: "", lead: "", timed: true, amount: "", tone: "out", icon: "link" },
    filed,
    ...(listedOn && { listedOn }),
  })
  const activity: EngineActivity = {
    items: [
      entry("sending", day(5), { type: "sent", status: "inProgress" }),
      entry("unclaimed", day(5), { type: "sent", status: "inProgress" }, "paylinks"),
      entry("received", day(4), { type: "received", status: "completed" }),
      entry("eth", day(3), { type: "deposits", status: "completed", invests: true }),
      entry("switch", day(2), { type: "moves", status: "failed", vaults: ["sky", "aave"] }),
      entry("move", day(1), { type: "moves", status: "completed", vaults: ["sky"] }),
    ],
    complete: true,
  }
  const listed = (filters: Partial<ActivityFilters>, given = activity) => {
    const all = { ...NO_FILTERS, ...filters }
    return filteredItems(given, all, filterTest(all, now))?.map(({ id }) => id)
  }
  assert.deepEqual(listed({}), ["sending", "received", "eth", "switch", "move"])
  assert.deepEqual(listed({ account: "wallet" }), ["sending", "received", "switch", "move"])
  assert.deepEqual(listed({ account: "investments" }), ["eth"])
  assert.deepEqual(listed({ account: "savings" }), ["switch", "move"])
  assert.deepEqual(listed({ account: "savings", vault: "aave" }), ["switch"])
  assert.deepEqual(listed({ types: ["sent", "received"] }), ["sending", "received"])
  assert.deepEqual(listed({ types: ["moves"], statuses: ["failed"] }), ["switch"])
  assert.deepEqual(listed({ date: { from: "2026-03-02", to: "2026-03-03" } }), ["eth", "switch"])

  const unread: EngineActivity = { ...activity, investing: "pending" }
  assert.equal(listed({ account: "wallet" }, unread), undefined)
  assert.equal(listed({ account: "investments" }, unread), undefined)
  assert.deepEqual(listed({ account: "savings" }, unread), ["switch", "move"])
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

test("a request link's badge reads as waiting until paid, and only a paid one counts as received", () => {
  const request = (paid: boolean, label: string, detected?: true): ActivityItem => ({
    ...at,
    direction: "in",
    pending: !paid,
    amount: "+$5.00",
    label,
    kind: "request",
    paid,
    link: true,
    ...(detected && { detected }),
  })
  const cases: [ActivityItem, string, boolean][] = [
    [request(false, "Unpaid"), "request", false],
    [request(false, "Payment detected", true), "pending", false],
    [request(true, "Paid"), "paid", true],
  ]
  for (const [item, tone, received] of cases) {
    assert.deepEqual(sheetStatus(item), { label: item.label, tone })
    assert.equal(matches(item, "received"), received)
    assert.equal(matches(item, "sent"), false)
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
  assert.equal(sheetStatus(item).tone, "request")
  assert.deepEqual(itemMark(item), { name: "Alice" })
  assert.equal(matches(item, "received"), false)
  assert.equal(matches(item, "sent"), false)
})

test("a request's badge takes its color from its fields: paid, its payment seen, or still owed", () => {
  const tone = (fields: { paid: boolean; detected?: true }) =>
    sheetStatus({
      ...at,
      title: "Request link",
      direction: "in",
      pending: !fields.paid,
      amount: "+$5.00",
      label: "Any words",
      kind: "request",
      link: true,
      ...fields,
    }).tone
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
const read = (items: ActivityItem[], complete = true): EngineActivity => ({
  items: items as ActivityEntry[],
  complete,
})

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

test("a bridged withdrawal shows Bridging as pending, and as failed when it needs recovery", () => {
  const base = {
    ...at,
    direction: "out" as const,
    amount: "-$30.00",
    kind: "withdrawal" as const,
    address: `0x${"ab".repeat(20)}`,
    network: "Base",
  }
  const bridging = sheetStatus({ ...base, state: "pending", pending: true, label: "Bridging" })
  assert.deepEqual(bridging, { label: "Bridging", tone: "pending" })
  const recoverable = sheetStatus({ ...base, state: "failed", label: "Needs recovery" })
  assert.deepEqual(recoverable, { label: "Needs recovery", tone: "failed" })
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
  assert.equal(matches(split, "received"), false)
  assert.equal(matches(split, "pending"), true)
  assert.equal(matches(split, "failed"), false)
})
