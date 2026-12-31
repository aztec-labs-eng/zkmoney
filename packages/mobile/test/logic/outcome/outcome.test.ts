import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  ActivityEntry,
  ActivityItem,
  EngineActivity,
  EngineSavingsLine,
} from "@obsidion/mobile-engine/protocol"
import { rowTime } from "../../../src/logic/time/time.ts"
import { copy } from "../../../src/logic/outcome/outcome.copy.ts"
import {
  cancelOutcome,
  claimOutcome,
  confirmedOutcome,
  droppedOutcome,
  itemOutcome,
  outcomeRetry,
  paymentOutcome,
  shownOutcome,
} from "../../../src/logic/outcome/outcome.ts"
import type { PayRequest } from "../../../src/logic/pay/pay.ts"
import type { EnginePayment } from "../../../src/logic/payment/payment.ts"

const NOW = 1_800_000_000_000
const TS = NOW - 60_000
const WHEN = rowTime(TS, NOW)
const ADDRESS = "0x71c7656ec7ab88b098defb751b7401b5f6d8976f"
const VAULTS = [{ id: "ssr", name: "Sky Savings Rate" }] as EngineSavingsLine[]
const ITEMS = {
  transfer: { title: "@leo", amount: "-$25.00", counterparty: { tag: "leo" }, unsent: "failed" },
  paylink: { title: "Sent via paylink", amount: "-$40.00", created: true, unsent: "failed" },
  withdrawal: { title: "0x71C7…976F", amount: "-$1200", address: ADDRESS, unsent: "failed" },
  in: { kind: "savingsMove", move: "in", amount: "-$300.00", savings: { amount: "+$300.00" } },
  out: {
    ...{ kind: "savingsMove", move: "out", direction: "in", amount: "+$300.00" },
    savings: { amount: "-$310.00" },
  },
  switch: { kind: "savingsMove", move: "switch", amount: "$300.00", savings: { amount: "" } },
}
/** A failed item, as Activity lists it. */
const item = (kind: keyof typeof ITEMS, more: object = {}) =>
  ({
    id: "t1",
    ts: TS,
    pending: false,
    direction: "out",
    kind,
    state: "failed",
    vault: "ssr",
    ...ITEMS[kind],
    ...more,
  } as ActivityItem)
const failedSend = (code = "tx.failed", more: object = {}) =>
  ({
    ...{ kind: "send", amount: "25", tag: "leo", since: TS, operationId: "t1" },
    ...{ step: "failed", during: "proving", failure: { code, report: "r1" } },
    ...more,
  } as EnginePayment)
const listing = (...items: ActivityItem[]): EngineActivity => ({
  items: items as ActivityEntry[],
  complete: true,
})
const running = { ...failedSend(), step: "proving" } as EnginePayment

test("a failed send's outcome says what didn't happen and where the money is", () => {
  assert.deepEqual(itemOutcome(item("transfer", { note: "Concert tickets" }), [], NOW), {
    icon: "arrow-up-right",
    title: "Not sent to @leo",
    subtitle: WHEN,
    amount: "-$25.00",
    facts: [
      [copy.facts.to, "@leo"],
      [copy.facts.message, "Concert tickets"],
    ],
    tile: {
      title: "Money not sent",
      body: "This payment didn't go through. Your $25.00 is still in your Wallet.",
    },
  })
})

test("each failed payment whose money never left has its own title, and why when known", () => {
  const cases: [item: ActivityItem, title: string, body: string][] = [
    [
      item("transfer", { unsent: "closed" }),
      "Not sent to @leo",
      "zk.money closed before this payment went out. Your $25.00 is still in your Wallet.",
    ],
    [
      item("paylink"),
      "Paylink not created",
      "The paylink wasn't created. Your $40.00 is still in your Wallet.",
    ],
    [
      item("withdrawal"),
      "Not withdrawn",
      "This withdrawal didn't go through. Your $1,200.00 is still in your Wallet.",
    ],
    [
      item("in"),
      "Not moved to Savings",
      "This move didn't go through, so your $300.00 is still in your Wallet.",
    ],
    [
      item("out"),
      "Not moved to Wallet",
      "This move didn't go through, so your $310.00 is still in Savings.",
    ],
  ]
  for (const [failed, title, body] of cases) {
    const outcome = itemOutcome(failed, VAULTS, NOW)
    assert.deepEqual([outcome?.title, outcome?.tile.body], [title, body])
  }
  assert.equal(itemOutcome(item("in"), VAULTS, NOW)?.subtitle, "Wallet to Sky Savings Rate")
})

test("the struck figure names the same money as the tile, in cents, with the row's sign", () => {
  const cases: [failed: ActivityItem, amount: string][] = [
    [item("withdrawal"), "-$1,200.00"],
    [item("withdrawal", { amount: "-<$0.01" }), "-<$0.01"],
    [item("in"), "-$300.00"],
    [item("out"), "+$310.00"],
    [item("out", { savings: { amount: "--" } }), "+$300.00"],
  ]
  for (const [failed, amount] of cases)
    assert.equal(itemOutcome(failed, VAULTS, NOW)?.amount, amount)
})

test("a failed ETH withdrawal's money is in Investments, and Try again opens it there in ETH", () => {
  const eth = { amount: "-0.02 ETH", invest: { symbol: "ETH", amount: "0.020000000000000001" } }
  const listed = item("withdrawal", { ...eth, id: "w1", operationId: "op-w" })
  const again = { kind: "investWithdraw", address: ADDRESS, ...eth.invest }
  const own = failedSend("tx.failed", {
    ...{ kind: "investWithdraw", amount: "0.02", tag: undefined, address: ADDRESS },
    operationId: "op-w",
  })
  const shown = shownOutcome(listed, own, listing(listed), [], NOW)
  assert.deepEqual(shown?.outcome, {
    icon: "bank",
    title: "Not withdrawn",
    subtitle: WHEN,
    amount: "-0.02 ETH",
    facts: [[copy.facts.to, listed.title]],
    tile: {
      title: "Money not withdrawn",
      body: "This withdrawal didn't go through. Your 0.02 ETH is still in Investments.",
    },
  })
  assert.equal(shown?.failure?.report, "r1")
  assert.deepEqual(shown?.retry, again)
  // As the last payment, its outcome is its row's, and none until Activity lists it in ETH.
  assert.deepEqual(shownOutcome("payment", own, listing(listed), [], NOW), shown)
  assert.equal(shownOutcome("payment", own, listing(), [], NOW), undefined)
  // After a restart the page holds no payment, so the row alone says where Try again goes.
  assert.deepEqual(outcomeRetry(listed, undefined), again)
  assert.equal(
    itemOutcome(item("withdrawal", { ...eth, unsent: "closed" }), [], NOW)?.tile.body,
    "zk.money closed before this withdrawal went out. Your 0.02 ETH is still in Investments.",
  )
})

test("an item whose money left, or may have, keeps its detail sheet", () => {
  const cases: [what: string, kept: ActivityItem][] = [
    ["a send on its way", item("transfer", { state: "pending", unsent: undefined })],
    ["a payment received", item("transfer", { direction: "in", unsent: undefined })],
    ["a claim, which may have been claimed since", item("paylink", { created: false })],
    ["a withdrawal that needs recovery", item("withdrawal", { unsent: undefined })],
    ["a move that didn't finish", item("in", { state: "stranded" })],
    ["a switch between two vaults", item("switch")],
  ]
  for (const [what, kept] of cases) assert.equal(itemOutcome(kept, VAULTS, NOW), undefined, what)
})

test("Wallet's row of a failed send opens its outcome before Activity lists it", () => {
  assert.deepEqual(paymentOutcome(failedSend(), NOW), itemOutcome(item("transfer"), [], NOW))
  assert.equal(
    paymentOutcome(failedSend("tx.interrupted"), NOW)?.tile.body,
    "zk.money closed before this payment went out. Your $25.00 is still in your Wallet.",
  )
  assert.equal(paymentOutcome(running, NOW), undefined)
})

test("Wallet's red tile opens the outcome of each failed payment it carries but a move", () => {
  const link = failedSend("tx.failed", { kind: "createPaylink", tag: undefined })
  assert.equal(paymentOutcome(link, NOW)?.title, "Paylink not created")
  const withdrawal = failedSend("tx.failed", { kind: "withdraw", tag: undefined, address: ADDRESS })
  assert.deepEqual(paymentOutcome(withdrawal, NOW)?.facts, [[copy.facts.to, "0x71c7…976f"]])
  const saved = [{ address: ADDRESS.toLowerCase(), name: "Ledger" }]
  assert.deepEqual(paymentOutcome(withdrawal, NOW, saved)?.facts, [[copy.facts.to, "Ledger"]])
  const claim = failedSend("tx.failed", { kind: "claimPaylink", amount: "40", tag: "nightowl" })
  assert.deepEqual(
    paymentOutcome(claim, NOW),
    claimOutcome({ amount: "$40.00", from: "@nightowl" }),
  )
  const move = failedSend("tx.failed", { kind: "moveSavings", tag: undefined, move: "in" })
  assert.equal(paymentOutcome(move, NOW), undefined)
})

test("a failed claim's tile opens its outcome after Activity lists the claim, whose row has none", () => {
  const claim = failedSend("tx.failed", { kind: "claimPaylink", amount: "40", tag: "nightowl" })
  const row = item("paylink", { created: false, operationId: "t1" })
  const shown = shownOutcome("payment", claim, listing(row), [], NOW)
  assert.equal(shown?.outcome.title, "Not claimed")
  assert.equal(shown?.failure?.report, "r1")
  assert.deepEqual(shown?.retry, { kind: "claim" })
  assert.deepEqual(shownOutcome(row, claim, listing(row), [], NOW), shown)
  const other = item("paylink", { id: "t0", created: false })
  assert.equal(shownOutcome(other, claim, listing(row, other), [], NOW), undefined)
})

test("a queued payment a restart dropped opens the outcome of a payment zk.money closed on", () => {
  const send = droppedOutcome({ kind: "send", amount: "25", tag: "leo" })
  assert.deepEqual(send, {
    icon: "arrow-up-right",
    title: "Not sent to @leo",
    amount: "-$25.00",
    facts: [[copy.facts.to, "@leo"]],
    tile: {
      title: "Money not sent",
      body: "zk.money closed before this payment went out. Your $25.00 is still in your Wallet.",
    },
  })
  assert.equal(
    droppedOutcome({ kind: "createPaylink", amount: "40" })?.title,
    "Paylink not created",
  )
  assert.equal(droppedOutcome({ kind: "moveSavings", amount: "300" }), undefined)
  const saved = [{ address: ADDRESS.toLowerCase(), name: "Ledger" }]
  const withdrawal = droppedOutcome({ kind: "withdraw", amount: "200", address: ADDRESS }, saved)
  assert.deepEqual(withdrawal?.facts, [[copy.facts.to, "Ledger"]])
})

test("Report sends the failure only while the page holds the payment the row is of", () => {
  const own = shownOutcome(
    item("transfer"),
    failedSend("tx.failed", { requestId: "q1" }),
    listing(item("transfer")),
    [],
    NOW,
  )
  assert.deepEqual(own?.failure, { code: "tx.failed", report: "r1" })
  assert.deepEqual(own?.retry, {
    ...{ kind: "tag", tag: "leo", amount: "25" },
    request: { id: "q1", amount: "25" },
  })
  const older = shownOutcome(item("transfer", { id: "t0" }), failedSend(), listing(), [], NOW)
  const again = older?.retry
  assert.deepEqual(
    [older?.failure, again && "amount" in again && again.amount],
    [undefined, "25.00"],
  )
  const withdrawn = item("withdrawal", { id: "w1", operationId: "op-w" })
  const withdrawal = failedSend("tx.failed", { kind: "withdraw", operationId: "op-w" })
  const ownRow = shownOutcome(withdrawn, withdrawal, listing(withdrawn), [], NOW)
  assert.equal(ownRow?.failure?.report, "r1")
  const standIn = shownOutcome("payment", failedSend(), listing(), [], NOW)
  assert.equal(standIn?.failure?.report, "r1")
})

test("Wallet's outcome follows the payment into its row, and goes once another payment runs", () => {
  const listed = listing(item("transfer", { note: "Rent" }))
  assert.deepEqual(shownOutcome("payment", failedSend(), listed, [], NOW)?.outcome.facts.at(-1), [
    copy.facts.message,
    "Rent",
  ])
  assert.equal(shownOutcome("payment", running, listing(), [], NOW), undefined)
})

test("Try again repeats a row's payment, where the pay sheet or the move sheet can", () => {
  const cases: [failed: ActivityItem, retry: unknown][] = [
    [item("transfer"), { kind: "tag", tag: "leo", amount: "25.00" }],
    [item("transfer", { counterparty: { address: "0x2e" } }), undefined],
    [item("paylink"), { kind: "link", amount: "40.00" }],
    [item("withdrawal"), { kind: "address", address: ADDRESS, amount: "1200.00", gas: "0" }],
    [item("withdrawal", { network: "Base" }), undefined],
    [item("in"), { kind: "move", direction: "in", amount: "300.00", vault: "ssr" }],
    [item("out"), { kind: "move", direction: "out", amount: "310.00", vault: "ssr" }],
  ]
  for (const [failed, retry] of cases) assert.deepEqual(outcomeRetry(failed, undefined), retry)
})

test("the pay sheet becomes the outcome of what it confirmed, as its row would open it", () => {
  const confirmed = (method: PayRequest["method"], params: object) => ({
    request: { method, params: { amount: "25", ...params } } as PayRequest,
    confirmedAt: TS,
  })
  const send = confirmed("send", { tag: "leo", note: "Concert tickets" })
  assert.deepEqual(
    confirmedOutcome(send, "@leo", { code: "tx.failed" }, NOW),
    itemOutcome(item("transfer", { note: "Concert tickets" }), [], NOW),
  )
  const cases: [method: PayRequest["method"], title: string | undefined, facts: unknown][] = [
    ["createPaylink", "Paylink not created", [[copy.facts.message, "Dinner"]]],
    ["withdraw", "Not withdrawn", [[copy.facts.to, "0x71C7…976F"]]],
    ["moveSavings", undefined, undefined],
    // The pay sheet never shows its units as dollars.
    ["investWithdraw", undefined, undefined],
    ["createRequestLink", undefined, undefined],
  ]
  for (const [method, title, facts] of cases) {
    const outcome = confirmedOutcome(
      confirmed(method, { note: "Dinner" }),
      "0x71C7…976F",
      undefined,
      NOW,
    )
    assert.deepEqual(
      [outcome?.title, outcome?.facts, outcome?.amount],
      [title, facts, title && "-$25.00"],
    )
  }
  assert.equal(
    confirmedOutcome(send, "@leo", { code: "tx.interrupted" }, NOW)?.tile.body,
    "zk.money closed before this payment went out. Your $25.00 is still in your Wallet.",
  )
  // A withdrawal's ETH for gas left beside its amount, so the outcome strikes the total, as the
  // payment notice's outcome does.
  const withGas = confirmed("withdraw", { address: "0x71C7", gas: "5000000000000000000" })
  const total = confirmedOutcome(withGas, "0x71C7…976F", { code: "tx.failed" }, NOW)
  assert.equal(total?.amount, "-$30.00")
  assert.match(total?.tile.body ?? "", /\$30\.00/)
})

test("a failed claim's outcome says the money is still in the paylink, from whom when known", () => {
  assert.deepEqual(claimOutcome({ amount: "$40.00", from: "@nightowl" }), {
    icon: "link",
    title: "Not claimed",
    subtitle: "Paylink from @nightowl",
    amount: "+$40.00",
    facts: [[copy.facts.from, "@nightowl"]],
    tile: {
      title: "Money not claimed",
      body: "The money is still in the paylink. Try again in a moment.",
    },
  })
  const unnamed = claimOutcome({ amount: "$1234.50" })
  assert.deepEqual([unnamed.subtitle, unnamed.facts, unnamed.amount], [undefined, [], "+$1,234.50"])
})

test("a failed cancel's outcome shows the paylink still standing, and what it still holds", () => {
  const made = item("paylink", {
    unsent: undefined,
    state: "success",
    pending: true,
    cancellable: true,
    label: "Unclaimed",
  })
  assert.deepEqual(cancelOutcome(made, NOW), {
    icon: "link",
    title: "Paylink not cancelled",
    subtitle: `Created ${WHEN.toLowerCase()}`,
    amount: "-$40.00",
    standing: { label: "Unclaimed", tone: "awaitingClaim" },
    facts: [],
    tile: {
      title: "Cancel didn't go through",
      body: "The paylink still holds $40.00, and anyone with the link can claim it.",
    },
  })
  const large = cancelOutcome({ ...made, amount: "-$1234.50" } as ActivityItem, NOW)
  assert.deepEqual(
    [large.amount, large.tile.body],
    ["-$1,234.50", "The paylink still holds $1,234.50, and anyone with the link can claim it."],
  )
})

test("Try again on a failed move types Savings' figure, never the network fee on top of it", () => {
  const moved = (direction: "in" | "out", amount?: string) => ({
    kind: "move",
    direction,
    ...(amount && { amount }),
    vault: "ssr",
  })
  const restored = failedSend("tx.interrupted", {
    ...{ kind: "moveSavings", amount: "301.234567", move: "in", vault: "ssr" },
  })
  const cases: [
    what: string,
    failed: ActivityItem,
    page: EnginePayment | undefined,
    retry: unknown,
  ][] = [
    [
      "a move in, whose wallet figure has its fee",
      item("in", { amount: "-$301.00" }),
      undefined,
      moved("in", "300.00"),
    ],
    [
      "a move out, whose wallet figure lacks its fee",
      item("out", { amount: "+$309.00" }),
      undefined,
      moved("out", "310.00"),
    ],
    [
      "a move whose vault isn't priced yet",
      item("in", { savings: { amount: "--" } }),
      undefined,
      moved("in"),
    ],
    [
      "a move the page restored, whose amount has its fee",
      item("in", { amount: "-$301.00" }),
      restored,
      moved("in", "300.00"),
    ],
  ]
  for (const [what, failed, page, retry] of cases)
    assert.deepEqual(outcomeRetry(failed, page), retry, what)
})
