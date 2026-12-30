// The payment's one Transition: each boundary moves it only from its own step.
import { describe, expect, it } from "vitest"
import { createPaymentStage, paymentTransition, type PaymentEvent } from "../src/app/paymentStage"
import type { PaymentRun } from "../src/protocol"

const AT = 1_800_000_000_000
const BEGIN: PaymentEvent = { kind: "begin", work: "send", flow: "send", amount: "25", tag: "leo" }
const SEND = { kind: "send", flow: "send", amount: "25", tag: "leo", startedAt: AT - 9 } as const
const at = (step: PaymentRun["step"], more: Partial<PaymentRun> = {}): PaymentRun => ({
  ...SEND,
  step,
  since: AT - 1,
  ...more,
})
const FAILURE = { code: "tx.failed" }

describe("payment transition", () => {
  it.each([
    { from: undefined, event: BEGIN, to: "preparing" },
    { from: at("sending", { failure: FAILURE }), event: BEGIN, to: "preparing" },
    { from: at("preparing"), event: { kind: "asked" }, to: "passkey" },
    { from: at("passkey"), event: { kind: "signed" }, to: "proving" },
    { from: at("proving"), event: { kind: "proved" }, to: "sending" },
  ] as { from?: PaymentRun; event: PaymentEvent; to: string }[])(
    "moves $from.step to $to on $event.kind",
    ({ from, event, to }) => {
      expect(paymentTransition(from, event, AT)).toMatchObject({ step: to, since: AT })
    },
  )

  it("begins a payment fresh, with no earlier payment's link or failure", () => {
    const earlier = at("sending", { url: "https://wallet.test/link#a", failure: FAILURE })
    expect(paymentTransition(earlier, BEGIN, AT)).toEqual({
      ...SEND,
      startedAt: AT,
      step: "preparing",
      since: AT,
    })
  })

  it("keeps the part of a withdrawal that lands as ETH", () => {
    const withdrawal = { ...BEGIN, work: "withdraw", flow: "withdraw", gas: "5" }
    expect(paymentTransition(undefined, withdrawal as PaymentEvent, AT)).toMatchObject({ gas: "5" })
  })

  it("keeps a Savings move's direction and vault", () => {
    const move = { ...BEGIN, work: "moveSavings", flow: "savings", move: "in", vault: "steak" }
    expect(paymentTransition(undefined, move as PaymentEvent, AT)).toMatchObject({
      kind: "moveSavings",
      move: "in",
      vault: "steak",
    })
  })

  it("dates a prepared send from its prepare, where its Operation began", () => {
    const prepared = { ...BEGIN, startedAt: AT - 600 } as PaymentEvent
    expect(paymentTransition(undefined, prepared, AT)).toMatchObject({
      startedAt: AT - 600,
      since: AT,
    })
  })

  it.each([
    { from: at("passkey"), event: { kind: "asked" } },
    { from: at("preparing"), event: { kind: "proved" } },
    { from: undefined, event: { kind: "proved" } },
    { from: at("proving", { failure: FAILURE }), event: { kind: "proved" } },
    { from: at("proving"), event: { kind: "lastSend", waiting: true } },
  ] as { from?: PaymentRun; event: PaymentEvent }[])(
    "keeps $from.step on $event.kind, which does not apply there",
    ({ from, event }) => {
      expect(paymentTransition(from, event, AT)).toBe(from)
    },
  )

  it("takes an earlier page's payment only while this page has none of its own", () => {
    const left = at("sending", { restored: true })
    expect(paymentTransition(undefined, { kind: "restored", run: left }, AT)).toBe(left)
    const own = at("passkey")
    expect(paymentTransition(own, { kind: "restored", run: left }, AT)).toBe(own)
  })

  it("names the phone key while it asks, and the passkey once it asks instead", () => {
    const phoneKey = paymentTransition(at("preparing"), { kind: "asked", phoneKey: true }, AT)
    expect(phoneKey).toEqual(at("passkey", { since: AT, phoneKey: true }))
    expect(paymentTransition(phoneKey, { kind: "asked" }, AT + 5)).toEqual(
      at("passkey", { since: AT }),
    )
  })

  it("forgets a payment whose passkey sheet closed before it proved", () => {
    const aborted: PaymentEvent = { kind: "aborted", failure: { code: "aborted" } }
    expect(paymentTransition(at("preparing"), aborted, AT)).toBeUndefined()
    expect(paymentTransition(at("passkey"), aborted, AT)).toBeUndefined()
    expect(paymentTransition(at("proving"), aborted, AT)).toEqual(
      at("proving", { failure: { code: "aborted" } }),
    )
  })

  it("keeps the step a failure came in", () => {
    const failed: PaymentEvent = { kind: "failed", failure: FAILURE }
    expect(paymentTransition(at("sending"), failed, AT)).toEqual(
      at("sending", { failure: FAILURE }),
    )
  })

  it("keeps a paylink's address once its create names it", () => {
    const link: PaymentEvent = { kind: "link", url: "https://wallet.test/link#a" }
    expect(paymentTransition(at("preparing"), link, AT)).toEqual(
      at("preparing", { url: "https://wallet.test/link#a" }),
    )
  })

  it("keeps Preparing while the sdk holds it for the last send's block, and times it again after", () => {
    const held = paymentTransition(at("preparing"), { kind: "lastSend", waiting: true }, AT)
    expect(held).toEqual(at("preparing", { since: AT, waitsForLast: true }))
    expect(paymentTransition(held, { kind: "lastSend", waiting: false }, AT + 5)).toEqual(
      at("preparing", { since: AT + 5 }),
    )
  })
})

describe("payment stage", () => {
  it("times each step by the page's clock, and keeps the payment an ignored event finds", () => {
    let now = AT
    const stage = createPaymentStage(() => now)
    stage.hear(BEGIN)
    const begun = stage.run.get()
    stage.hear({ kind: "proved" })
    expect(stage.run.get()).toBe(begun)
    now += 3
    stage.hear({ kind: "asked" })
    expect(stage.run.get()).toMatchObject({ step: "passkey", since: AT + 3, startedAt: AT })
  })

  it("holds the tasks while a payment sends, through its passkey, but not while it waits for the last send", () => {
    const stage = createPaymentStage(() => AT)
    stage.sending.set(true)
    stage.hear(BEGIN)
    expect(stage.holdsTasks.get()).toBe(true)
    stage.hear({ kind: "lastSend", waiting: true })
    expect(stage.holdsTasks.get()).toBe(false)
    stage.hear({ kind: "lastSend", waiting: false })
    stage.hear({ kind: "asked" })
    stage.hear({ kind: "signed" })
    stage.hear({ kind: "proved" })
    expect(stage.holdsTasks.get()).toBe(true)
    stage.sending.set(false)
    expect(stage.holdsTasks.get()).toBe(false)
  })
})
