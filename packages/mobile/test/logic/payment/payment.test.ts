import assert from "node:assert/strict"
import { mock, test } from "node:test"
import type {
  ActivityEntry,
  EngineActivity,
  OperationView,
  PaymentRun,
  RecordsView,
} from "@obsidion/mobile-engine/protocol"
import rowCopy from "../../../../wallet-features/src/activity/ActivityFeedEntry/ActivityFeedEntry.copy.ts"
import { held } from "../../../src/logic/engineClient/heldStore.ts"
import { copy as activityCopy } from "../../../src/logic/activity/activity.copy.ts"
import { withRow } from "../../../src/logic/demo/demoRow.ts"
import { rowTime } from "../../../src/logic/time/time.ts"
import { shortAddress } from "../../../src/logic/withdraw/withdraw.ts"
import { copy } from "../../../src/logic/payment/payment.copy.ts"
import {
  beatWords,
  droppedNotice,
  failedKey,
  followPayment,
  holdsNext,
  INCLUDED_WAIT_MS,
  linkStanding,
  listedItem,
  noticeHaptic,
  onWallet,
  paymentFigure,
  noticeUntil,
  paymentNotice,
  paymentOf,
  payeeOf,
  paymentRow,
  paymentSince,
  queuePayment,
  retryOf,
  SENT_NOTE_MS,
  shownLink,
  sheetBeat,
  SLOW_PREPARING_MS,
  slowFor,
  spendable,
  type EnginePayment,
  type LinkStanding,
} from "../../../src/logic/payment/payment.ts"

const NOW = 1_800_000_000_000
const HASH = "0x0e"
const SEND = { kind: "send", amount: "25.00", tag: "leo", since: NOW - 1_000 } as const
const LINK = { kind: "createPaylink", amount: "25.00", since: NOW - 1_000 } as const
const at = (step: EnginePayment["step"], more: object = {}, about: object = SEND) =>
  ({ ...about, step, ...more } as EnginePayment)
const SENT = at("sent", { txHash: HASH })
const MINED = at("settled", { txHash: HASH, inBlock: true })
const GAVE_UP = at("settled", { txHash: HASH, inBlock: false })
const failed = (during: string, about: object = SEND) =>
  at("failed", { during, failure: { code: "tx.failed" } }, about)
const NOTHING: EngineActivity = { items: [], complete: true }
const transfer = withRow({
  id: "t1",
  ts: NOW,
  direction: "out",
  pending: false,
  title: "@leo",
  amount: "-$25.00",
  tx: { hash: HASH, url: "https://explorer.test/tx" },
  kind: "transfer",
  state: "success",
  counterparty: { tag: "leo" },
})
const LISTED: EngineActivity = { items: [transfer], complete: true }

test("a payment's figure is its decimal text in dollars and cents", () => {
  assert.equal(paymentFigure("25.00"), "$25.00")
  assert.equal(paymentFigure("25"), "$25.00")
  assert.equal(paymentFigure("1234.5"), "$1234.50")
})

test("the sheet follows only a payment that began after it asked for one", () => {
  assert.equal(paymentSince(MINED, NOW), undefined)
  assert.equal(paymentSince(undefined, NOW), undefined)
  const ours = at("passkey", { since: NOW + 5 })
  assert.equal(paymentSince(ours, NOW), ours)
})

test("Wallet carries a payment once the passkey answered", () => {
  const cases: [EnginePayment, boolean][] = [
    [at("preparing"), false],
    [at("passkey"), false],
    [at("proving"), true],
    [at("sending"), true],
    [SENT, true],
    [MINED, true],
    // A failure before the passkey answered stays on the sheet's form.
    [failed("preparing"), false],
    [failed("passkey"), false],
    [failed("proving"), true],
    [failed("sent"), true],
    [at("passkey", {}, LINK), false],
    [at("proving", {}, LINK), true],
    [at("sending", {}, LINK), true],
    [at("sent", { txHash: HASH }, LINK), true],
    [failed("passkey", LINK), false],
    [failed("proving", LINK), true],
    [failed("sent", LINK), true],
  ]
  for (const [payment, carried] of cases)
    assert.equal(onWallet(payment), carried, `${payment.kind} ${payment.step}`)
})

test("the page holds the next payment until the last one has landed", () => {
  assert.equal(holdsNext(undefined), false)
  for (const step of ["preparing", "passkey", "proving", "sending"] as const)
    assert.equal(holdsNext(at(step)), true, step)
  assert.equal(holdsNext(SENT), true)
  assert.equal(holdsNext(MINED), false)
  assert.equal(holdsNext(failed("sent")), false)
})

test("the page holds the next payment while it watches one it said no block has yet", () => {
  assert.equal(holdsNext(GAVE_UP), true)
})

test("a pay sheet spends the balance less the payment the page still holds", () => {
  const balance = { atomic: "100000000", decimals: 6 }
  for (const last of [at("proving"), SENT])
    assert.equal(spendable(balance, last)?.atomic, "75000000")
  const claim = at("proving", {}, { kind: "claimPaylink", amount: "25", since: NOW })
  const cancel = at("proving", {}, { kind: "cancelPaylink", amount: "25", since: NOW })
  // A move to Wallet brings money in; a move to Savings takes it out, as a send does.
  const move = { kind: "moveSavings", amount: "25", since: NOW } as const
  const toWallet = at("proving", {}, { ...move, move: "out" })
  assert.equal(spendable(balance, at("proving", {}, { ...move, move: "in" }))?.atomic, "75000000")
  for (const last of [MINED, failed("sent"), claim, cancel, toWallet, undefined])
    assert.deepEqual(spendable(balance, last), balance, last?.step ?? "none")
  assert.equal(spendable({ atomic: "10000000", decimals: 6 }, SENT)?.atomic, "0")
  assert.equal(spendable(undefined, SENT), undefined)
})

test("a pay sheet keeps a payment the page said no block has yet off the balance", () => {
  const balance = { atomic: "100000000", decimals: 6 }
  assert.equal(spendable(balance, GAVE_UP)?.atomic, "75000000")
})

/** A payment the person confirmed, and how many times the sheet asked the page for it. */
const confirmed = () => {
  let asked = 0
  return { queue: queuePayment(() => asked++), asked: () => asked }
}

test("a payment confirmed while the last one runs waits until it lands, then goes once", () => {
  const { queue, asked } = confirmed()
  queue.hear(at("proving"), true)
  queue.hear(SENT, true)
  assert.equal(asked(), 0)
  queue.hear(MINED, true)
  // The state comes again, and the app leaves and returns, with no second request.
  queue.hear(MINED, true)
  queue.hear(MINED, false)
  queue.hear(MINED, true)
  assert.equal(asked(), 1)
})

test("a payment waits while the page watches the last one past five minutes, then goes once it lands", () => {
  // Confirmed before the page said no block has the last one yet, and after.
  for (const first of [SENT, GAVE_UP]) {
    const { queue, asked } = confirmed()
    assert.equal(queue.hear(first, true), false)
    assert.equal(queue.hear(GAVE_UP, true), false)
    assert.equal(asked(), 0, first.step)
    queue.hear(MINED, true)
    queue.hear(MINED, true)
    assert.equal(asked(), 1, first.step)
  }
})

test("a payment waiting on one the page watches past five minutes holds when that one fails", () => {
  const { queue, asked } = confirmed()
  queue.hear(GAVE_UP, true)
  assert.equal(queue.hear(failed("sent"), true), true)
  assert.equal(asked(), 0)
})

test("a payment confirmed after the last one failed, or with none, goes at once", () => {
  for (const last of [failed("sent"), failed("proving"), undefined]) {
    const { queue, asked } = confirmed()
    queue.hear(last, true)
    assert.equal(asked(), 1, last?.step ?? "none")
  }
})

test("a payment whose last one landed while the app was away goes once it is back in front", () => {
  const { queue, asked } = confirmed()
  queue.hear(SENT, true)
  queue.hear(SENT, false)
  queue.hear(MINED, false)
  assert.equal(asked(), 0)
  queue.hear(MINED, true)
  assert.equal(asked(), 1)
})

test("a payment whose sheet closed while it waited never goes", () => {
  const { queue, asked } = confirmed()
  queue.hear(SENT, true)
  queue.cancel()
  queue.hear(MINED, true)
  assert.equal(asked(), 0)
})

test("a payment whose last one failed while it waited holds, and goes only if sent anyway", () => {
  // A failure while it proves, and a transaction the node dropped or that reverted.
  for (const lost of [failed("proving"), failed("sent")]) {
    const { queue, asked } = confirmed()
    assert.equal(queue.hear(at("proving"), true), false)
    assert.equal(queue.hear(lost, true), true)
    // The state comes again, and the app leaves and returns: the payment notice keeps the failure.
    queue.hear(lost, true)
    queue.hear(lost, false)
    assert.equal(queue.hear(lost, true), true)
    assert.equal(asked(), 0)
    // Sent anyway, it still asks only in front, and once.
    queue.sendAnyway()
    queue.hear(lost, false)
    assert.equal(asked(), 0)
    queue.hear(lost, true)
    queue.hear(lost, true)
    assert.equal(asked(), 1)
  }
})

test("a held payment closed instead never goes", () => {
  const { queue, asked } = confirmed()
  queue.hear(SENT, true)
  queue.hear(failed("sent"), true)
  assert.equal(queue.cancel(), true)
  queue.sendAnyway()
  queue.hear(failed("sent"), true)
  assert.equal(asked(), 0)
})

test("closing a sheet says whether it stopped a payment that had not gone", () => {
  const waiting = confirmed()
  waiting.queue.hear(SENT, true)
  assert.equal(waiting.queue.cancel(), true)
  // Closed in the frame the payment went: the passkey asks, so the sheet must stay.
  const gone = confirmed()
  gone.queue.hear(MINED, true)
  assert.equal(gone.queue.cancel(), false)
  assert.equal(gone.asked(), 1)
})

test("the sheet waits for the last payment while the sdk holds this one for its block", () => {
  const held = at("preparing", { waitsForLast: true })
  assert.equal(sheetBeat(held), "landing")
  // So it never says the first payment after sign-in is slow.
  assert.equal(slowFor(sheetBeat(held), NOW - 60_000, NOW), undefined)
  assert.equal(sheetBeat(at("preparing")), "preparing")
})

test("the sheet's beat is the payment's step, and stays on Sending once the node has it", () => {
  assert.equal(sheetBeat(undefined), "preparing")
  assert.equal(sheetBeat(at("passkey")), "passkey")
  assert.equal(sheetBeat(at("sending", {}, LINK)), "sending")
  // Until the sheet shows the link or the form again, it never steps back to Preparing.
  assert.equal(sheetBeat(at("sent", { txHash: HASH }, LINK)), "sending")
  assert.equal(sheetBeat(at("settled", { txHash: HASH, inBlock: true }, LINK)), "sending")
  assert.equal(sheetBeat(failed("proving", LINK)), "proving")
  assert.equal(sheetBeat(failed("passkey")), "passkey")
})

test("the passkey's beat names Face ID, Touch ID, or fingerprint or face while the phone key asks", () => {
  const asking = at("passkey", { phoneKey: "faceID" })
  assert.equal(beatWords(copy.beat, "passkey", asking), copy.phoneKeyBeat.faceID)
  assert.equal(beatWords(copy.beat, "proving", asking), copy.beat.proving)
  assert.equal(beatWords(copy.beat, "passkey", at("passkey")), copy.beat.passkey)
})

test("a paylink's sheet follows the node once it has the paylink, and says unsent only when nothing moved", () => {
  const sending = at("sending", {}, LINK)
  const sent = at("sent", { txHash: HASH }, LINK)
  const landed = at("settled", { txHash: HASH, inBlock: true }, LINK)
  const dropped = failed("sent", LINK)
  const tx = { code: "tx.failed" }
  const refused = { code: "sponsorship.feesTooHigh" }
  // The flow's TxInFlightError: the submit failed after the node took the transaction.
  const inFlight = { code: "unknown", report: "r1" }
  // The phone ended the page's process, or a new page replaced it, before the page replied.
  const lost = { code: "wallet.lost" }
  // The page that loaded next restored a paylink the last one proved and never sent.
  const interrupted = at("failed", { during: "proving", failure: { code: "tx.interrupted" } }, LINK)
  type Given = Partial<Parameters<typeof linkStanding>[0]>
  const none = { payment: undefined, last: undefined, failure: undefined, linked: false }
  const cases: [string, Given, LinkStanding][] = [
    ["sending", { payment: sending }, { kind: "pending" }],
    ["sent", { payment: sent }, { kind: "pending" }],
    // Past five minutes with no block, the page still watches it.
    [
      "no block yet",
      { payment: at("settled", { txHash: HASH, inBlock: false }, LINK) },
      { kind: "pending" },
    ],
    ["landed", { payment: landed }, { kind: "confirmed" }],
    ["dropped", { payment: dropped }, { kind: "unsent", failure: tx }],
    // The reply with the link can come before the page posts that the node has it.
    ["replied early", { payment: sending, linked: true }, { kind: "pending" }],
    // The page replies once the paylink is in a block, and may have emptied its Stores since.
    ["replied, page emptied", { last: sent, linked: true }, { kind: "confirmed" }],
    [
      "refused before the node",
      { payment: sending, failure: refused },
      { kind: "unsent", failure: refused },
    ],
    [
      "refused, page emptied",
      { last: sending, failure: refused },
      { kind: "unsent", failure: refused },
    ],
    ["in flight", { payment: sent, failure: inFlight }, { kind: "pending" }],
    ["in flight, page emptied", { last: sent, failure: inFlight }, { kind: "pending" }],
    ["in flight, landed", { payment: landed, failure: inFlight }, { kind: "confirmed" }],
    [
      "in flight, dropped",
      { payment: dropped, failure: inFlight },
      { kind: "unsent", failure: tx },
    ],
    // The page emptied its Stores, and its lost reply has not come yet.
    ["page emptied", { last: sending }, { kind: "pending" }],
    ["lost while sending", { last: sending, failure: lost }, { kind: "unknown" }],
    ["lost, nothing seen", { failure: lost }, { kind: "unknown" }],
    ["lost at the node", { last: sent, failure: lost }, { kind: "pending" }],
    ["lost, restored while sending", { payment: sending, failure: lost }, { kind: "unknown" }],
    ["lost, restored at the node", { payment: sent, failure: lost }, { kind: "pending" }],
    ["lost, restored and landed", { payment: landed, failure: lost }, { kind: "confirmed" }],
    [
      "lost, restored never sent",
      { payment: interrupted, last: sending, failure: lost },
      { kind: "unsent", failure: { code: "tx.interrupted" } },
    ],
  ]
  for (const [name, given, standing] of cases)
    assert.deepEqual(linkStanding({ ...none, ...given }), standing, name)
})

test("a paylink's sheet shows its link once the passkey answered, until it lands or fails", () => {
  const URL = "https://wallet.test/link#p1"
  const named = { ...LINK, url: URL }
  for (const step of ["preparing", "passkey"] as const)
    assert.equal(shownLink(at(step, {}, named)), undefined, step)
  for (const step of ["proving", "sending"] as const)
    assert.equal(shownLink(at(step, {}, named)), URL)
  assert.equal(shownLink(at("sent", { txHash: HASH }, named)), URL)
  assert.equal(shownLink(at("settled", { txHash: HASH, inBlock: true }, named)), URL)
  // A failure after the passkey answered is the link's, which the sheet says didn't go through.
  assert.equal(shownLink(failed("proving", named)), URL)
  assert.equal(shownLink(failed("passkey", named)), undefined)
  // A page that names no link early leaves the sheet waiting for its reply.
  assert.equal(shownLink(at("proving", {}, LINK)), undefined)
  assert.equal(shownLink(at("proving", { url: URL })), undefined)
  assert.equal(shownLink(undefined), undefined)
})

test("a slow Preparing says how long it has run, from 20 s on", () => {
  const since = NOW - SLOW_PREPARING_MS
  assert.equal(slowFor("preparing", since + 1, NOW), undefined)
  assert.equal(slowFor("preparing", since, NOW), "0:20")
  assert.equal(slowFor("preparing", since - 3_000, NOW), "0:23")
  assert.equal(slowFor("passkey", since, NOW), undefined)
})

test("the payment notice names the beat while the page proves and sends", () => {
  assert.deepEqual(paymentNotice(at("proving"), NOTHING, false, NOW), {
    kind: "running",
    beat: "proving",
    paused: false,
    amount: "$25.00",
    tag: "leo",
  })
  assert.deepEqual(paymentNotice(at("sending"), NOTHING, true, NOW), {
    kind: "running",
    beat: "sending",
    paused: true,
    amount: "$25.00",
    tag: "leo",
  })
  assert.equal(paymentNotice(at("passkey"), NOTHING, false, NOW), undefined)
  assert.equal(paymentNotice(undefined, NOTHING, false, NOW), undefined)
  // A paylink's sheet can close once its link shows, and Wallet carries it from there, payee-less.
  assert.deepEqual(paymentNotice(at("proving", {}, LINK), NOTHING, false, NOW), {
    kind: "running",
    beat: "proving",
    paused: false,
    amount: "$25.00",
  })
  assert.equal(paymentNotice(at("passkey", {}, LINK), NOTHING, false, NOW), undefined)
  // As the sheet showed it, with its thousands.
  const large = at("proving", {}, { ...SEND, amount: "1234.50" })
  assert.equal(paymentNotice(large, NOTHING, false, NOW)?.amount, "$1,234.50")
})

test("the payment notice says the send went for a few seconds, then goes until the block", () => {
  const sent = at("sent", { txHash: HASH, since: NOW })
  assert.equal(paymentNotice(sent, NOTHING, false, NOW + SENT_NOTE_MS - 1)?.kind, "sent")
  assert.equal(paymentNotice(sent, NOTHING, false, NOW + SENT_NOTE_MS), undefined)
  // A paylink's sheet said it was ready.
  const link = at("sent", { txHash: HASH, since: NOW }, LINK)
  assert.equal(paymentNotice(link, NOTHING, false, NOW), undefined)
})

test("the payment notice goes once the payment is in a block, and stays when the page gave up", () => {
  assert.equal(paymentNotice(MINED, NOTHING, false, NOW), undefined)
  assert.equal(paymentNotice(GAVE_UP, NOTHING, false, NOW)?.kind, "unconfirmed")
  // Until the page lists the transfer, which settles what the page could not.
  assert.equal(paymentNotice(GAVE_UP, LISTED, false, NOW), undefined)
})

test("the amber tile stays while Activity lists the payment as pending, from its confirm", () => {
  const pending: EngineActivity = {
    items: [{ ...transfer, pending: true }],
    complete: true,
  }
  assert.equal(paymentNotice(GAVE_UP, pending, false, NOW)?.kind, "unconfirmed")
})

test("the payment notice leaves a paylink's cancel to its own sheet", () => {
  const ran = { kind: "cancelPaylink", amount: "25", since: NOW - 1_000 }
  assert.equal(paymentNotice(at("proving", {}, ran), NOTHING, false, NOW), undefined)
  assert.equal(paymentNotice(failed("proving", ran), NOTHING, false, NOW), undefined)
})

test("an Invest withdrawal's ETH figure never shows or spends as dollars", () => {
  const ran = { kind: "investWithdraw", amount: "0.05", address: HASH, since: NOW - 1_000 }
  for (const payment of [at("proving", {}, ran), at("sent", { txHash: HASH }, ran)]) {
    assert.equal(paymentNotice(payment, NOTHING, false, NOW), undefined)
    assert.equal(noticeUntil(payment), undefined)
  }
  const balance = { atomic: "100000000", decimals: 6 }
  assert.deepEqual(spendable(balance, at("proving", {}, ran)), balance)
})

test("Wallet's tiles show an Invest withdrawal that failed or waits unconfirmed, in ETH as its row", () => {
  const ran = { kind: "investWithdraw", amount: "0.05", address: HASH, operationId: "op-w" }
  const row = (more: object) => ({
    items: [
      {
        ...transfer,
        kind: "withdrawal",
        operationId: "op-w",
        amount: "-0.05 ETH",
        address: HASH,
        ...more,
      } as ActivityEntry,
    ],
    complete: true,
  })
  const pending = row({ pending: true, state: "pending" })
  const unsent = row({ state: "failed", unsent: "failed" })
  const closed = row({ state: "failed", unsent: "closed" })
  const landed = row({ state: "success" })
  const interrupted = { during: "proving", failure: { code: "tx.interrupted" } }
  const stalled = at("settled", { txHash: HASH, inBlock: false }, ran)
  const eth = { amount: "0.05 ETH", address: HASH }
  const cases: [string, EnginePayment, EngineActivity, ReturnType<typeof paymentNotice>][] = [
    ["failed as it proved", failed("proving", ran), unsent, { ...eth, kind: "failed" }],
    ["failed after the node had it", failed("sent", ran), unsent, { ...eth, kind: "failed" }],
    [
      "zk.money closed on it",
      at("failed", interrupted, ran),
      closed,
      { ...eth, kind: "failed", closed: true },
    ],
    ["unconfirmed", stalled, pending, { ...eth, kind: "unconfirmed" }],
    ["failed, and its row still pending", failed("sent", ran), pending, undefined],
    ["unconfirmed, and its row done", stalled, landed, undefined],
    ["in a block", at("settled", { txHash: HASH, inBlock: true }, ran), pending, undefined],
    ["proving, under its sheet", at("proving", {}, ran), pending, undefined],
    ["just sent, as its sheet says", at("sent", { txHash: HASH }, ran), pending, undefined],
  ]
  for (const [what, payment, activity, notice] of cases) {
    assert.deepEqual(paymentNotice(payment, activity, false, NOW), notice, what)
    assert.equal(paymentNotice(payment, NOTHING, false, NOW), undefined, `${what}, not listed`)
  }
})

test("the payment notice words a Savings move as a move, never as a paylink", () => {
  const ran = { kind: "moveSavings", amount: "25", move: "in", since: NOW - 1_000 }
  assert.deepEqual(paymentNotice(at("proving", {}, ran), NOTHING, false, NOW), {
    kind: "running",
    beat: "proving",
    paused: false,
    amount: "$25.00",
    move: { direction: "in" },
  })
  assert.deepEqual(paymentNotice(failed("sending", ran), NOTHING, false, NOW), {
    kind: "failed",
    amount: "$25.00",
    move: { direction: "in" },
  })
})

test("Wallet's red tile says zk.money closed when the payment never went out", () => {
  const closed = at("failed", { during: "proving", failure: { code: "tx.interrupted" } })
  assert.deepEqual(paymentNotice(closed, NOTHING, false, NOW), {
    kind: "failed",
    closed: true,
    amount: "$25.00",
    tag: "leo",
  })
  assert.deepEqual(paymentNotice(failed("proving"), NOTHING, false, NOW), {
    kind: "failed",
    amount: "$25.00",
    tag: "leo",
  })
})

test("a failed payment's tile goes by one key per payment, kept once its outcome opened", () => {
  const ran = failed("proving", { ...SEND, operationId: "op-1" })
  assert.equal(failedKey(ran), "failed:op-1")
  assert.equal(failedKey(failed("proving")), `failed:send@${SEND.since}`)
  assert.equal(failedKey(SENT), undefined)
  assert.equal(failedKey(undefined), undefined)
})

test("the payment notice carries a paylink's claim until its money is in, then says so for a few seconds", () => {
  const claim = { kind: "claimPaylink", amount: "25", tag: "leo", since: NOW - 1_000 } as const
  assert.equal(paymentNotice(at("passkey", {}, claim), NOTHING, false, NOW), undefined)
  assert.deepEqual(paymentNotice(at("proving", {}, claim), NOTHING, false, NOW), {
    kind: "running",
    beat: "proving",
    paused: false,
    amount: "$25.00",
    tag: "leo",
    claim: true,
  })
  // The node holds the claim, but its money is in only once a block has it.
  const held = at("sent", { txHash: HASH, since: NOW }, claim)
  assert.equal(paymentNotice(held, NOTHING, false, NOW + SENT_NOTE_MS)?.kind, "running")
  const landed = at("settled", { txHash: HASH, inBlock: true, since: NOW }, claim)
  assert.equal(paymentNotice(landed, NOTHING, false, NOW + SENT_NOTE_MS - 1)?.kind, "sent")
  assert.equal(paymentNotice(landed, NOTHING, false, NOW + SENT_NOTE_MS), undefined)
  assert.equal(paymentNotice(failed("proving", claim), NOTHING, false, NOW)?.kind, "failed")
})

test("the payment notice says a payment it carried failed", () => {
  assert.equal(paymentNotice(failed("proving"), NOTHING, false, NOW)?.kind, "failed")
  assert.equal(paymentNotice(failed("sent"), NOTHING, false, NOW)?.kind, "failed")
  assert.equal(paymentNotice(failed("passkey"), NOTHING, false, NOW), undefined)
  // A move that failed once the node had its burn may have moved its money, and says so.
  const move = { kind: "moveSavings", amount: "25", move: "in", since: NOW } as const
  assert.deepEqual(paymentNotice(failed("sent", move), NOTHING, false, NOW)?.move, {
    direction: "in",
    reached: true,
  })
  assert.deepEqual(paymentNotice(failed("proving", move), NOTHING, false, NOW)?.move, {
    direction: "in",
  })
})

test("the payment notice keys its haptic on the payment: success once the node has it, failure once it failed", () => {
  const felt = (payment: EnginePayment | undefined, now: number) =>
    noticeHaptic(payment, paymentNotice(payment, NOTHING, false, now))
  const first = { ...SEND, operationId: "op-1" }
  const second = { ...SEND, amount: "5.00", operationId: "op-2" }
  const sent = (about: object) => at("sent", { txHash: HASH, since: NOW }, about)
  // One key while "Sent" shows, so drawing it again plays nothing more.
  assert.deepEqual(felt(sent(first), NOW), { key: "sent:op-1", haptic: "success" })
  assert.deepEqual(felt(sent(first), NOW + SENT_NOTE_MS - 1), felt(sent(first), NOW))
  assert.equal(felt(sent(first), NOW + SENT_NOTE_MS), undefined)
  // The next payment, and the same payment failing, each have their own.
  assert.deepEqual(felt(sent(second), NOW), { key: "sent:op-2", haptic: "success" })
  assert.deepEqual(felt(failed("sent", first), NOW), { key: "failed:op-1", haptic: "failure" })
  // A run that failed before its Operation is keyed on when it failed: Try again's failure is new.
  const retried = failed("proving", { ...SEND, since: NOW + 3_000 })
  assert.equal(felt(failed("proving"), NOW)?.haptic, "failure")
  assert.deepEqual(felt(failed("proving"), NOW + 1_000), felt(failed("proving"), NOW))
  assert.deepEqual(felt(retried, NOW + 3_000), {
    key: `failed:send@${NOW + 3_000}`,
    haptic: "failure",
  })
  // None while it runs, once the page gave up on its block, for a paylink's link, or for a drop.
  assert.equal(felt(at("sending", {}, first), NOW), undefined)
  assert.equal(felt(GAVE_UP, NOW), undefined)
  assert.equal(felt(sent(LINK), NOW), undefined)
  assert.equal(
    noticeHaptic(undefined, droppedNotice({ kind: "send", amount: "5", tag: "bob" })),
    undefined,
  )
})

test("the payment notice says a queued payment a restart dropped, a send's or a paylink's", () => {
  assert.equal(droppedNotice(undefined), undefined)
  assert.deepEqual(droppedNotice({ kind: "send", amount: "5", tag: "bob" }), {
    amount: "$5.00",
    tag: "bob",
    kind: "dropped",
  })
  assert.deepEqual(droppedNotice({ kind: "createPaylink", amount: "12.5" }), {
    amount: "$12.50",
    kind: "dropped",
  })
})

test("Try again opens the pay sheet to the same payee with the same amount", () => {
  assert.deepEqual(retryOf({ amount: "25", tag: "leo" }), {
    kind: "tag",
    tag: "leo",
    amount: "25",
  })
  assert.deepEqual(retryOf({ amount: "12.5" }), {
    kind: "link",
    amount: "12.5",
  })
  // A send that paid a contact's request pays that request again, for the amount it sent.
  assert.deepEqual(retryOf({ amount: "25", tag: "leo", requestId: "r1" }), {
    kind: "tag",
    tag: "leo",
    amount: "25",
    request: { id: "r1", amount: "25" },
  })
  assert.deepEqual(retryOf({ amount: "25", tag: "leo", requestId: "r1", requesterPin: "0xa1" }), {
    kind: "tag",
    tag: "leo",
    amount: "25",
    request: { id: "r1", amount: "25", requesterPin: "0xa1" },
  })
  const address = `0x${"ab".repeat(20)}`
  assert.deepEqual(retryOf({ amount: "3", address }), {
    kind: "address",
    address,
    amount: "3",
    gas: "0",
  })
  // The sheet adds ETH for gas on top, so it opens with the amount less that share, and the share.
  const gas = `5${"0".repeat(18)}`
  assert.deepEqual(retryOf({ amount: "30", address, gas }), {
    kind: "address",
    address,
    amount: "25.00",
    gas,
  })
  // Another chain's withdrawal offers no Try again.
  assert.equal(retryOf({ amount: "3", address, chainId: 8453 }), undefined)
})

/** The row in the web's words, as Root draws it. */
const rowOf = (payment: Parameters<typeof paymentRow>[0], activity: EngineActivity) =>
  paymentRow(payment, activity, NOW, rowCopy.status)

test("a send's row leads Wallet's activity from its proof until the page lists its transfer", () => {
  const moving = {
    counterparty: "@leo",
    amount: "-$25.00",
    icon: "arrow-up-right",
    tone: "muted",
    badge: { state: "progress", label: rowCopy.status.inProgress },
    timestamp: "",
  }
  assert.deepEqual(rowOf(at("proving"), NOTHING), { ...moving, detail: copy.proving })
  assert.deepEqual(rowOf(SENT, NOTHING), { ...moving, detail: rowCopy.status.sending })
  assert.equal(rowOf(at("passkey"), NOTHING), undefined)
  // No second row once the page lists the transfer, or the Operation's row before its hash.
  assert.equal(rowOf(SENT, LISTED), undefined)
  const proving = at("proving", { operationId: "send-1" })
  const operationRow = { ...transfer, id: "send-1", pending: true }
  assert.equal(rowOf(proving, { items: [operationRow], complete: true }), undefined)
  assert.equal(rowOf(at("sent", { txHash: HASH }, LINK), NOTHING), undefined)
})

test("a payment finds its row by the Operation that made it, and none without one", () => {
  const withdrawal = { ...transfer, id: "w1", kind: "withdrawal", operationId: "op-w" }
  const rows = { items: [transfer, withdrawal], complete: true } as EngineActivity
  assert.equal(listedItem(failed("proving", { ...SEND, operationId: "op-w" }), rows), withdrawal)
  assert.equal(listedItem(failed("proving"), rows), undefined)
})

test("a send's row reads as the transfer's once it is in a block, and Failed when it failed", () => {
  const mined = rowOf(MINED, NOTHING)
  assert.equal(mined?.detail, undefined)
  assert.equal(mined?.badge, undefined)
  assert.equal(mined?.timestamp, rowTime(MINED.since, NOW))
  const { failed: label } = rowCopy.status
  const lost = rowOf(failed("proving"), NOTHING)
  assert.equal(lost?.detail, label)
  assert.equal(lost?.tone, "failed")
  assert.deepEqual(lost?.badge, { state: "failed", label })
  // A failed send keeps the sign of the way its money went.
  assert.equal(lost?.amount, "-$25.00")
  assert.equal(mined?.amount, "-$25.00")
  const unconfirmed = rowOf(GAVE_UP, NOTHING)
  assert.equal(unconfirmed?.detail, activityCopy.status.pending)
  assert.equal(unconfirmed?.badge?.state, "progress")
  // The page stopped waiting, so the row says when.
  assert.equal(unconfirmed?.timestamp, rowTime(GAVE_UP.since, NOW))
})

const RUN: PaymentRun = {
  kind: "send",
  flow: "send",
  amount: "25.00",
  tag: "leo",
  startedAt: NOW - 9_000,
  step: "proving",
  since: NOW - 2_000,
}
const op = (state: OperationView["state"], more: Partial<OperationView> = {}): OperationView => ({
  operationId: "send-1",
  flow: "send",
  state,
  startedAt: NOW - 8_000,
  ...(state !== "local" && { txHash: HASH }),
  ...more,
})

test("a payment follows the page's run until its Operation holds the transaction, then the Operation", () => {
  const sentAt = NOW - 1_000
  assert.equal(paymentOf(undefined, undefined, sentAt, NOW), undefined)
  // A move to or from Savings keeps its direction and its vault.
  const move: PaymentRun = {
    ...RUN,
    kind: "moveSavings",
    flow: "savings",
    tag: undefined,
    move: "in",
    vault: "steak",
  }
  assert.equal(paymentOf(move, undefined, sentAt, NOW)?.move, "in")
  assert.equal(paymentOf(move, undefined, sentAt, NOW)?.vault, "steak")
  // The ETH in a withdrawal's amount stays named, so Try again can take it off.
  assert.equal(paymentOf({ ...RUN, gas: "5" }, undefined, sentAt, NOW)?.gas, "5")
  // While the phone key asks, the payment names how the phone checks its owner, or fingerprint or
  // face when the phone can't say.
  const touchID = () => ({ kind: "touchID", ready: true } as const)
  assert.equal(
    paymentOf({ ...RUN, phoneKey: true }, undefined, sentAt, NOW, touchID)?.phoneKey,
    "touchID",
  )
  assert.equal(
    paymentOf({ ...RUN, phoneKey: true }, undefined, sentAt, NOW)?.phoneKey,
    "biometrics",
  )
  assert.deepEqual(paymentOf(RUN, op("local"), sentAt, NOW), {
    ...SEND,
    operationId: "send-1",
    step: "proving",
    since: RUN.since,
  })
  assert.deepEqual(paymentOf(RUN, op("sent"), sentAt, NOW), {
    ...SEND,
    operationId: "send-1",
    step: "sent",
    since: sentAt,
    txHash: HASH,
  })
  assert.deepEqual(paymentOf(RUN, op("settled", { endedAt: NOW }), sentAt, NOW), {
    ...SEND,
    operationId: "send-1",
    step: "settled",
    since: NOW,
    txHash: HASH,
    inBlock: true,
  })
  assert.deepEqual(
    paymentOf(RUN, op("failed", { endedAt: NOW, failure: { code: "tx.dropped" } }), sentAt, NOW),
    {
      ...SEND,
      operationId: "send-1",
      step: "failed",
      since: NOW,
      during: "sent",
      failure: { code: "tx.dropped" },
      txHash: HASH,
    },
  )
})

test("a payment gives up on its block five minutes after the node has it, and keeps its link", () => {
  const sentAt = NOW - INCLUDED_WAIT_MS
  const link = {
    ...RUN,
    kind: "createPaylink",
    flow: "paylink-create",
    tag: undefined,
    url: "https://w/link#a",
  } as const
  assert.deepEqual(paymentOf(link, op("sent", { flow: "paylink-create" }), sentAt, NOW), {
    ...LINK,
    operationId: "send-1",
    url: link.url,
    step: "settled",
    since: NOW,
    txHash: HASH,
    inBlock: false,
  })
})

test("a payment that failed before its transaction names the step it failed in", () => {
  const failure = { code: "aborted" }
  assert.deepEqual(paymentOf({ ...RUN, failure }, undefined, NOW, NOW), {
    ...SEND,
    step: "failed",
    since: RUN.since,
    during: "proving",
    failure,
  })
})

test("the payment Store joins the run with its own Operation alone, and moves on with the clock", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW })
  try {
    const run = held<PaymentRun | undefined>(undefined)
    const operations = held<RecordsView<OperationView>>({
      records: [],
      loaded: true,
      failed: false,
    })
    const payment = followPayment(run, operations)
    const seen: (EnginePayment | undefined)[] = []
    const stop = payment.subscribe(() => seen.push(payment.get()))
    run.set(RUN)
    // Another flow's Operation and one from before the run are not this payment's.
    operations.set({
      records: [
        op("sent", { flow: "paylink-create" }),
        op("sent", { startedAt: RUN.startedAt - 1 }),
      ],
      loaded: true,
      failed: false,
    })
    assert.equal(payment.get()?.step, "proving")
    operations.set({ records: [op("sent")], loaded: true, failed: false })
    assert.deepEqual(payment.get(), {
      ...SEND,
      operationId: "send-1",
      step: "sent",
      since: NOW,
      txHash: HASH,
    })
    mock.timers.tick(INCLUDED_WAIT_MS)
    assert.deepEqual(
      seen.map((p) => p && [p.step, "inBlock" in p && p.inBlock]),
      [
        ["proving", false],
        ["sent", false],
        ["settled", false],
      ],
    )
    stop()
  } finally {
    mock.timers.reset()
  }
})

test("the payment Store reads the phone's check once for each run the phone key asks for", () => {
  const run = held<PaymentRun | undefined>({ ...RUN, step: "passkey", phoneKey: true })
  const operations = held<RecordsView<OperationView>>({ records: [], loaded: true, failed: false })
  let reads = 0
  const faceID = () => {
    reads++
    return { kind: "faceID", ready: true } as const
  }
  const payment = followPayment(run, operations, () => NOW, faceID)
  const stop = payment.subscribe(() => {})
  run.set({ ...RUN, phoneKey: true })
  operations.set({ records: [op("sent")], loaded: true, failed: false })
  assert.equal(payment.get()?.phoneKey, "faceID")
  assert.equal(reads, 1)
  run.set({ ...RUN, startedAt: NOW, step: "passkey", phoneKey: true })
  assert.equal(reads, 2)
  stop()
})

test("a send prepared after the payment landed is not that payment's Operation", () => {
  const run = held<PaymentRun | undefined>({ ...RUN, step: "sending" })
  const operations = held<RecordsView<OperationView>>({
    records: [
      op("settled", { endedAt: NOW - 1_000 }),
      // The pay sheet prepares the next send up to its passkey, under an Operation of its own.
      op("local", { operationId: "send-2", startedAt: NOW - 1_000 }),
    ],
    loaded: true,
    failed: false,
  })
  const payment = followPayment(run, operations)
  const stop = payment.subscribe(() => {})
  assert.deepEqual(payment.get(), {
    ...SEND,
    operationId: "send-1",
    step: "settled",
    since: NOW - 1_000,
    txHash: HASH,
    inBlock: true,
  })
  assert.equal(holdsNext(payment.get()), false)
  stop()
})

test("a payment an earlier page left holds the next one and the balance, and gives up five minutes after its proof", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW })
  try {
    const proved = NOW - 60_000
    const left = held<PaymentRun | undefined>({
      ...RUN,
      step: "sending",
      since: proved,
      restored: true,
    })
    const operations = held<RecordsView<OperationView>>({
      records: [op("sent", { startedAt: RUN.startedAt })],
      loaded: true,
      failed: false,
    })
    const payment = followPayment(left, operations)
    const stop = payment.subscribe(() => {})
    assert.deepEqual(payment.get(), {
      ...SEND,
      operationId: "send-1",
      step: "sent",
      since: proved,
      txHash: HASH,
    })
    assert.equal(holdsNext(payment.get()), true)
    const balance = { atomic: "100000000", decimals: 6, symbol: "USD" }
    assert.equal(spendable(balance, payment.get())?.atomic, "75000000")
    mock.timers.tick(INCLUDED_WAIT_MS - 60_000)
    assert.deepEqual(payment.get(), {
      ...SEND,
      operationId: "send-1",
      step: "settled",
      since: proved + INCLUDED_WAIT_MS,
      txHash: HASH,
      inBlock: false,
    })
    stop()
  } finally {
    mock.timers.reset()
  }
})

test("a payment names its payee by @tag, a saved wallet's name, else the short address", () => {
  const address = "0x2823b9e3b8e5a1c6c0f4d1f6f0b7a9e2d4c552CE"
  const l1Wallets = [{ address: address.toLowerCase(), name: "Meta Test" }]
  assert.equal(payeeOf({ tag: "ada" }, l1Wallets), "@ada")
  assert.equal(payeeOf({ address }, l1Wallets), "Meta Test")
  assert.equal(payeeOf({ address }), shortAddress(address))
  assert.equal(payeeOf({}), undefined)
})

test("a payment waiting on a paylink's claim or cancel holds when it fails, so the payment notice keeps that failure", () => {
  for (const kind of ["claimPaylink", "cancelPaylink"] as const) {
    const { queue, asked } = confirmed()
    queue.hear({ ...at("proving"), kind }, true)
    assert.equal(queue.hear({ ...failed("proving"), kind }, true), true, kind)
    assert.equal(asked(), 0, kind)
  }
})
