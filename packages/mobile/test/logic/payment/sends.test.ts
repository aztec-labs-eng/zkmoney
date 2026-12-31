import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityEntry, EngineReply } from "@obsidion/mobile-engine/protocol"
import type { PayRequest } from "../../../src/logic/pay/pay.ts"
import { paymentNotice, type EnginePayment } from "../../../src/logic/payment/payment.ts"
import { followSends, type Send } from "../../../src/logic/payment/sends.ts"

function store<T>() {
  let value: T | undefined
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    set(next: T | undefined) {
      value = next
      for (const listener of listeners) listener()
    },
  }
}

const SEND: PayRequest = { method: "send", params: { amount: "5", tag: "alex" } }
const LINK: PayRequest = { method: "createPaylink", params: { amount: "5" } }
const INVEST: PayRequest = {
  method: "investWithdraw",
  params: {
    id: "eth",
    address: "0x1f",
    amount: "0.05",
    reviewed: {
      amount: "50",
      networkFee: "2",
      relayerFloor: "1",
      protocolFee: "1",
      receives: "47",
    },
  },
}

const running = (step: "passkey" | "proving", since = Date.now()): EnginePayment => ({
  kind: "send",
  amount: "5",
  tag: "alex",
  since,
  step,
})
const LAST = running("proving", Date.now() - 60_000)
const landed = (): EnginePayment => ({
  ...LAST,
  since: Date.now(),
  step: "settled",
  txHash: "0x1",
  inBlock: true,
})
const failed = (): EnginePayment => ({
  ...LAST,
  since: Date.now(),
  step: "failed",
  during: "proving",
  failure: { code: "unknown" },
})
type Reply = EngineReply<PayRequest["method"]>
const carried = (send: Send | undefined) => (send?.step === "asked" ? send.carried : undefined)
const stopped = (send: Send | undefined) => (send?.step !== "asked" ? send?.stopped : undefined)

/** A phone whose page records what it was asked, and replies when told to. */
function phone() {
  const payment = store<EnginePayment>()
  const state = store<{ account?: object }>()
  state.set({ account: {} })
  const focus = store<boolean>()
  focus.set(true)
  const asked: string[] = []
  const holds: object[] = []
  const replies: ((reply: Reply) => void)[] = []
  const ask = (method: string, params: { action?: string }) => {
    asked.push(method === "queueAction" ? `${method}:${params.action}` : method)
    if (params.action === "hold") holds.push(params)
    return new Promise<Reply>((resolve) => replies.push(resolve))
  }
  const sends = followSends(
    {
      payment,
      getState: state.get as never,
      subscribe: state.subscribe,
      request: ask as never,
      requestSigned: ask as never,
    },
    { inFront: () => !!focus.get(), subscribe: focus.subscribe },
  )
  return {
    payment,
    state,
    sends,
    asked,
    holds,
    /** The page's reply to the latest request. */
    async reply(reply: Reply) {
      replies.at(-1)?.(reply)
      await new Promise((resolve) => setImmediate(resolve))
    },
    goTo: (inFront: boolean) => focus.set(inFront),
  }
}

test("a confirmed send goes at once, and Wallet carries it once its passkey answered", () => {
  const { payment, sends, asked } = phone()
  sends.pay(SEND)
  assert.deepEqual(asked, ["send"])
  assert.equal(sends.get()?.step, "asked")
  payment.set(running("passkey"))
  assert.equal(carried(sends.get()), undefined)
  payment.set(running("proving"))
  assert.equal(carried(sends.get()), true)
})

test("a withdrawal to another chain that waits keeps its chain in the page's hold", () => {
  const { payment, sends, holds } = phone()
  payment.set(LAST)
  sends.pay({
    method: "withdraw",
    params: { amount: "5", address: "0x1f", chainId: 42161, lands: "4" },
  })
  assert.deepEqual(holds, [
    {
      action: "hold",
      kind: "withdraw",
      amount: "5",
      address: "0x1f",
      chainId: 42161,
    },
  ])
})

test("a withdrawal with ETH for gas that waits keeps its total and the share", () => {
  const { payment, sends, holds } = phone()
  payment.set(LAST)
  const gas = `5${"0".repeat(18)}`
  sends.pay({ method: "withdraw", params: { amount: "25.00", address: "0x1f", gas } })
  assert.deepEqual(holds, [
    { action: "hold", kind: "withdraw", amount: "30.00", address: "0x1f", gas },
  ])
})

test("a withdrawal from Investments that waits asks the page to hold nothing", () => {
  const { payment, sends, asked } = phone()
  payment.set(LAST)
  sends.pay(INVEST)
  assert.equal(sends.get()?.step, "waiting")
  assert.deepEqual(asked, [])
  payment.set(landed())
  assert.deepEqual(asked, ["investWithdraw"])
})

test("a send waits while the amber tile shows an unconfirmed withdrawal from Investments", () => {
  const { payment, sends, asked } = phone()
  const ran = { kind: "investWithdraw", amount: "0.05", address: "0x1f", operationId: "op-w" }
  const about = { ...ran, since: Date.now(), step: "settled", txHash: "0x1" }
  const row = { kind: "withdrawal", operationId: "op-w", amount: "-0.05 ETH", pending: true }
  const listed = { items: [row as ActivityEntry], complete: true }
  const tile = () => paymentNotice(payment.get(), listed, false, Date.now())?.kind
  payment.set({ ...about, inBlock: false } as EnginePayment)
  sends.pay(SEND)
  assert.equal(tile(), "unconfirmed")
  assert.equal(sends.get()?.step, "waiting")
  assert.deepEqual(asked, ["queueAction:hold"])
  payment.set({ ...about, inBlock: true } as EnginePayment)
  assert.equal(tile(), undefined)
  assert.deepEqual(asked, ["queueAction:hold", "send"])
})

test("Wallet carries a move to or from Savings once its passkey answered, as it does a send", () => {
  const { payment, sends, asked } = phone()
  sends.pay({ method: "moveSavings", params: { direction: "in", amount: "1000.00", terms: "sky" } })
  assert.deepEqual(asked, ["moveSavings"])
  const move = { kind: "moveSavings", amount: "1000.00", move: "in", since: Date.now() } as const
  payment.set({ ...move, step: "passkey" })
  assert.equal(carried(sends.get()), undefined)
  payment.set({ ...move, step: "proving" })
  assert.equal(carried(sends.get()), true)
})

test("a send waits for the last payment to land and the app in front, then goes once", () => {
  const { payment, sends, asked, goTo } = phone()
  payment.set(LAST)
  sends.pay(SEND)
  assert.deepEqual(asked, ["queueAction:hold"])
  assert.equal(sends.get()?.step, "waiting")
  goTo(false)
  payment.set(landed())
  assert.deepEqual(asked, ["queueAction:hold"])
  goTo(true)
  assert.deepEqual(asked, ["queueAction:hold", "send"])
})

test("the block that lets a send go, in the same millisecond, does not carry it", (t) => {
  t.mock.method(Date, "now", () => 1_000)
  const { payment, sends, goTo } = phone()
  payment.set({ ...LAST, since: 500 })
  sends.pay(SEND)
  payment.set({ ...landed(), since: 1_000 })
  assert.equal(sends.get()?.step, "asked")
  // The passkey's sheet takes the app out of front, which the store hears.
  goTo(false)
  assert.equal(carried(sends.get()), undefined)
})

test("a send whose last payment failed while it waited goes only if the person says so", () => {
  const { payment, sends, asked } = phone()
  payment.set(LAST)
  sends.pay(SEND)
  payment.set(failed())
  assert.equal(sends.get()?.step, "held")
  assert.deepEqual(asked, ["queueAction:hold"])
  sends.sendAnyway()
  assert.deepEqual(asked, ["queueAction:hold", "send"])
})

test("a held send confirmed again from its sheet goes once, as the form now has it", () => {
  const { payment, sends, asked, goTo } = phone()
  payment.set(LAST)
  sends.pay(SEND)
  payment.set(failed())
  assert.equal(sends.get()?.step, "held")
  const edited: PayRequest = { method: "send", params: { amount: "7", tag: "alex" } }
  sends.pay(edited)
  assert.deepEqual(asked, ["queueAction:hold", "queueAction:forget", "send"])
  assert.deepEqual(sends.get()?.request, edited)
  // The passkey's sheet takes the app out of front, and back.
  goTo(false)
  goTo(true)
  payment.set(running("proving", Date.now() + 1))
  assert.deepEqual(asked, ["queueAction:hold", "queueAction:forget", "send"])
  assert.equal(carried(sends.get()), true)
})

test("a held send the person drops never goes, and the page drops its hold", () => {
  const { payment, sends, asked, goTo } = phone()
  payment.set(LAST)
  sends.pay(SEND)
  payment.set(failed())
  assert.equal(sends.cancel(), true)
  sends.sendAnyway()
  goTo(false)
  goTo(true)
  payment.set(landed())
  assert.deepEqual(asked, ["queueAction:hold", "queueAction:forget"])
})

test("a held send that the person cancels still shows as held while its sheet closes", () => {
  const { payment, sends } = phone()
  payment.set(LAST)
  sends.pay(SEND)
  payment.set(failed())
  sends.cancel()
  const shown = sends.get()
  assert.equal(shown?.step, "held")
  assert.equal(shown?.step === "held" && shown.stopped, true)
})

test("cancel stops a waiting send and the page's hold, but not a send that went", () => {
  const { payment, sends, asked } = phone()
  payment.set(LAST)
  sends.pay(SEND)
  assert.equal(sends.cancel(), true)
  // A closing sheet still shows its wait.
  assert.equal(stopped(sends.get()), true)
  payment.set(landed())
  assert.deepEqual(asked, ["queueAction:hold", "queueAction:forget"])

  const went = phone()
  went.sends.pay(SEND)
  assert.equal(went.sends.cancel(), false)
  assert.equal(went.sends.get()?.step, "asked")
})

test("a waiting send never goes once the account signed out", () => {
  const { payment, state, sends, asked } = phone()
  payment.set(LAST)
  sends.pay(SEND)
  state.set({})
  payment.set(landed())
  assert.equal(stopped(sends.get()), true)
  assert.deepEqual(asked, ["queueAction:hold"])
})

test("the store keeps what the page's reply left, and Wallet carries a send it said it sent", async () => {
  const link = phone()
  link.sends.pay(LINK)
  await link.reply({ ok: true, value: { url: "https://zk.money/p/1" } } as Reply)
  const shown = link.sends.get()
  assert.equal(shown?.step === "asked" && shown.result?.outcome?.kind, "link")
  assert.equal(carried(shown), undefined)

  const sent = phone()
  sent.sends.pay(SEND)
  await sent.reply({ ok: true, value: {} } as Reply)
  assert.equal(carried(sent.sends.get()), true)
})

test("carries nothing for an earlier payment, another kind, or a send a new sheet replaced", async () => {
  const { payment, sends, reply } = phone()
  sends.pay(SEND)
  payment.set(LAST)
  assert.equal(carried(sends.get()), undefined)
  payment.set({ kind: "cancelPaylink", amount: "5", since: Date.now(), step: "proving" })
  assert.equal(carried(sends.get()), undefined)

  sends.clear()
  await reply({ ok: true, value: {} } as Reply)
  assert.equal(sends.get(), undefined)
})
