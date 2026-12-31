import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineAccount, EngineActivity } from "@obsidion/mobile-engine/protocol"
import {
  droppedVoiceKey,
  hearOnce,
  noticeUntil,
  noticeVoiceKey,
  paymentNotice,
  failedKey,
  SENT_NOTE_MS,
  toldOnSheet,
  type EnginePayment,
} from "../../../src/logic/payment/payment.ts"
import { BAR_TABS, tabOpen, type BarTab } from "../../../src/logic/stack/stack.ts"

const NOW = 1_800_000_000_000
const HASH = "0x0e"
const NOTHING: EngineActivity = { items: [], complete: true }
const SEND = { kind: "send", amount: "25.00", tag: "leo", since: NOW - 1_000 } as const
const CLAIM = { kind: "claimPaylink", amount: "25.00", tag: "leo", since: NOW - 1_000 } as const
const LINK = { kind: "createPaylink", amount: "25.00", since: NOW - 1_000 } as const
const MOVE = { kind: "moveSavings", amount: "25.00", move: "in", since: NOW - 1_000 } as const
const WITHDRAW = {
  kind: "withdraw",
  amount: "25.00",
  address: `0x${"ab".repeat(20)}`,
  since: NOW - 1_000,
} as const

const at = (step: EnginePayment["step"], more: object = {}, about: object = SEND) =>
  ({ ...about, step, ...more } as EnginePayment)

const failed = (during: string, about: object = SEND, more: object = {}) =>
  at("failed", { during, failure: { code: "tx.failed" }, ...more }, about)

test("noticeUntil schedules a clock deadline only for timed sent notices", () => {
  const cases: [string, EnginePayment | undefined, number | undefined][] = [
    ["absent", undefined, undefined],
    ["proving send", at("proving"), undefined],
    ["sending send", at("sending"), undefined],
    ["sent send", at("sent", { txHash: HASH, since: NOW }), NOW + SENT_NOTE_MS],
    ["sent withdrawal", at("sent", { txHash: HASH, since: NOW }, WITHDRAW), NOW + SENT_NOTE_MS],
    ["sent Savings move", at("sent", { txHash: HASH, since: NOW }, MOVE), NOW + SENT_NOTE_MS],
    ["sent paylink (sheet handles it)", at("sent", { txHash: HASH, since: NOW }, LINK), undefined],
    [
      "sent cancelPaylink (sheet handles it)",
      at("sent", { txHash: HASH, since: NOW }, { kind: "cancelPaylink", amount: "25", since: NOW }),
      undefined,
    ],
    [
      "sent claim (still running until block)",
      at("sent", { txHash: HASH, since: NOW }, CLAIM),
      undefined,
    ],
    [
      "unconfirmed claim",
      at("settled", { txHash: HASH, since: NOW, inBlock: false }, CLAIM),
      undefined,
    ],
    [
      "landed claim",
      at("settled", { txHash: HASH, since: NOW, inBlock: true }, CLAIM),
      NOW + SENT_NOTE_MS,
    ],
    ["failed send", failed("proving"), undefined],
  ]
  for (const [name, payment, until] of cases) {
    assert.equal(noticeUntil(payment), until, name)
  }
})

test("PaymentVoice speaks a payment outcome once across tab switches, and resets for the next payment", () => {
  const hears = hearOnce()
  const spoken: string[] = []
  const observe = (payment: EnginePayment | undefined, now: number, tab: BarTab) => {
    // Switching tabs changes which tab is open, while one mounted PaymentVoice observes the payment.
    assert.equal(tabOpen(tab, { bar: tab, tab, contactsFrom: "send", person: false }, false), true)
    const notice = paymentNotice(payment, NOTHING, false, now)
    const key = noticeVoiceKey(payment, notice)
    if (hears(key) && key) spoken.push(key)
  }

  const first = { ...SEND, operationId: "op-1" }
  const sent = at("sent", { txHash: HASH, since: NOW }, first)

  // Advancing through preparing -> passkey -> proving -> sending stays silent.
  observe(at("preparing", {}, first), NOW, "accounts")
  observe(at("passkey", {}, first), NOW, "accounts")
  observe(at("proving", {}, first), NOW, "wallet")
  observe(at("sending", {}, first), NOW, "savings")
  assert.deepEqual(spoken, [])

  // Reaching sent speaks once even as every tab opens while the notice stands.
  for (const tab of BAR_TABS) observe(sent, NOW, tab)
  observe(sent, NOW + SENT_NOTE_MS - 1, "accounts")
  assert.deepEqual(spoken, ["sent:op-1"])

  // Once the 4 s window passes and the payment settles, nothing replays.
  observe(sent, NOW + SENT_NOTE_MS, "wallet")
  observe(
    at("settled", { txHash: HASH, inBlock: true, since: NOW + SENT_NOTE_MS }, first),
    NOW + SENT_NOTE_MS,
    "savings",
  )
  assert.deepEqual(spoken, ["sent:op-1"])

  // A failure on the same operation, or a new payment succeeding, each speaks once.
  observe(failed("sent", first), NOW + SENT_NOTE_MS, "accounts")
  observe(failed("sent", first), NOW + SENT_NOTE_MS + 100, "wallet")
  const second = { ...SEND, operationId: "op-2" }
  observe(at("sent", { txHash: HASH, since: NOW + 10_000 }, second), NOW + 10_000, "savings")
  assert.deepEqual(spoken, ["sent:op-1", "failed:op-1", "sent:op-2"])
})

test("a failed Invest withdrawal is told once, by the sheet that sent it or by Wallet", () => {
  const hears = hearOnce()
  const spoken: string[] = []
  const observe = (payment: EnginePayment, askedAt: number | undefined, seen: string[]) => {
    const { operationId } = payment
    const row = { kind: "withdrawal", operationId, amount: "-0.05 ETH", unsent: "failed" }
    const listed = { items: [row], complete: true } as unknown as EngineActivity
    const told = toldOnSheet(payment, askedAt, new Set(seen)) ? undefined : payment
    const tile = paymentNotice(told, listed, false, NOW)
    const key = noticeVoiceKey(told, tile)
    if (hears(key) && key) spoken.push(key)
    return tile?.kind
  }
  const about = { kind: "investWithdraw", amount: "0.05", address: "0x1f" }
  const first = failed("sent", { ...about, operationId: "op-1", since: NOW })
  const second = failed("proving", { ...about, operationId: "op-2", since: NOW + 2_000 })
  const third = failed("proving", { ...about, operationId: "op-3", since: NOW + 4_000 })

  // Its sheet had closed, so Wallet says it, and a new sheet for the next one doesn't repeat it.
  assert.equal(observe(first, undefined, []), "failed")
  assert.equal(observe(first, NOW + 1_000, []), "failed")
  assert.equal(observe(first, undefined, []), "failed")
  assert.deepEqual(spoken, ["failed:op-1"])

  // The sheet that sent the next one says its failure, which stays said once the person left it or
  // confirmed again.
  assert.equal(observe(second, NOW + 1_000, []), undefined)
  assert.equal(observe(second, undefined, [failedKey(second)!]), undefined)
  assert.equal(observe(second, NOW + 3_000, [failedKey(second)!]), undefined)
  assert.deepEqual(spoken, ["failed:op-1"])

  // Its sheet closed without saying how it ended, as when the page went away, so Wallet does.
  assert.equal(observe(third, NOW + 3_000, []), undefined)
  assert.equal(observe(third, undefined, []), "failed")
  assert.deepEqual(spoken, ["failed:op-1", "failed:op-3"])
})

test("noticeVoiceKey speaks only sent and failed outcomes across payment kinds", () => {
  const cases: [string, EnginePayment, string | undefined][] = [
    ["proving send", at("proving", { operationId: "op-1" }), undefined],
    [
      "unconfirmed send",
      at("settled", { txHash: HASH, inBlock: false, operationId: "op-1" }),
      undefined,
    ],
    [
      "sent paylink",
      at("sent", { txHash: HASH, since: NOW, operationId: "op-1" }, LINK),
      undefined,
    ],
    ["failed paylink", failed("proving", LINK, { operationId: "op-1" }), "failed:op-1"],
    [
      "sent claim (still sending)",
      at("sent", { txHash: HASH, since: NOW, operationId: "op-1" }, CLAIM),
      undefined,
    ],
    [
      "landed claim",
      at("settled", { txHash: HASH, since: NOW, inBlock: true, operationId: "op-1" }, CLAIM),
      "sent:op-1",
    ],
    ["failed claim", failed("proving", CLAIM, { operationId: "op-1" }), "failed:op-1"],
    [
      "sent Savings move",
      at("sent", { txHash: HASH, since: NOW, operationId: "op-1" }, MOVE),
      "sent:op-1",
    ],
    ["failed Savings move", failed("sent", MOVE, { operationId: "op-1" }), "failed:op-1"],
    [
      "failed cancelPaylink",
      failed("proving", { kind: "cancelPaylink", amount: "25", since: NOW }),
      undefined,
    ],
  ]
  for (const [name, payment, expected] of cases) {
    assert.equal(
      noticeVoiceKey(payment, paymentNotice(payment, NOTHING, false, NOW)),
      expected,
      name,
    )
  }
})

test("droppedVoiceKey speaks a standing dropped payment once on mount, ignores wallet-name updates, and resets when cleared", () => {
  const hears = hearOnce()
  const spoken: string[] = []
  const observe = (dropped: EngineAccount["dropped"]) => {
    const key = droppedVoiceKey(dropped)
    if (hears(key) && key) spoken.push(key)
  }

  const droppedWithdraw: EngineAccount["dropped"] = {
    kind: "withdraw",
    amount: "25",
    address: WITHDRAW.address,
  }
  // Speaks once immediately when mounted on a standing dropped withdrawal.
  observe(droppedWithdraw)
  // Does not repeat when contacts/l1Wallets arrive or tabs switch with the same dropped payment.
  observe({ ...droppedWithdraw })
  observe({ ...droppedWithdraw })
  assert.equal(spoken.length, 1)

  // Clearing dropped resets the tracker so a later dropped payment speaks once.
  observe(undefined)
  observe(droppedWithdraw)
  assert.equal(spoken.length, 2)
  assert.equal(spoken[0], spoken[1])
})
