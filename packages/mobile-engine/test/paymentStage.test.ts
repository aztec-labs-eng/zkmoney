// The payment's one Transition: each boundary moves it only from its own step.
import { describe, expect, it } from "vitest"
import { createPaymentStage, paymentTransition, type PaymentEvent } from "../src/app/paymentStage"
import type { EnginePayment } from "../src/protocol"

const AT = 1_800_000_000_000
const HASH = "0x01"
const SEND = { kind: "send", amount: "25", tag: "leo" } as const
const at = (step: EnginePayment["step"], more = {}) =>
  ({ ...SEND, step, since: AT - 1, ...more } as EnginePayment)

describe("payment transition", () => {
  it.each([
    {
      from: undefined,
      event: { kind: "begin", work: "send", amount: "25", tag: "leo" },
      to: "preparing",
    },
    {
      from: at("settled", { txHash: HASH, inBlock: true }),
      event: { kind: "begin", work: "send", amount: "25", tag: "leo" },
      to: "preparing",
    },
    { from: at("preparing"), event: { kind: "asked" }, to: "passkey" },
    { from: at("passkey"), event: { kind: "signed" }, to: "proving" },
    { from: at("proving"), event: { kind: "proved" }, to: "sending" },
    { from: at("proving"), event: { kind: "sent", txHash: HASH }, to: "sent" },
    { from: at("sending"), event: { kind: "sent", txHash: HASH }, to: "sent" },
  ] as { from?: EnginePayment; event: PaymentEvent; to: string }[])(
    "moves $from.step to $to on $event.kind",
    ({ from, event, to }) => {
      expect(paymentTransition(from, event, AT)).toMatchObject({ ...SEND, step: to, since: AT })
    },
  )

  it.each([
    { name: "a proof made for no payment", from: undefined, event: { kind: "proved" } },
    { name: "a proof before the passkey answered", from: at("passkey"), event: { kind: "proved" } },
    { name: "a second signature", from: at("proving"), event: { kind: "signed" } },
    {
      name: "a payment while one proves",
      from: at("proving"),
      event: { kind: "begin", work: "send", amount: "9" },
    },
    {
      name: "a payment while one waits for its block",
      from: at("sent", { txHash: HASH }),
      event: { kind: "begin", work: "send", amount: "9" },
    },
    {
      name: "another transaction's block",
      from: at("sent", { txHash: HASH }),
      event: { kind: "included", txHash: "0x02", inclusion: "mined" },
    },
    {
      name: "a block before the node took it",
      from: at("sending"),
      event: { kind: "included", txHash: HASH, inclusion: "mined" },
    },
    {
      name: "a failure once the node has it",
      from: at("sent", { txHash: HASH }),
      event: { kind: "failed", failure: { code: "tx.failed" } },
    },
    {
      name: "a closed sheet once the node has it",
      from: at("sent", { txHash: HASH }),
      event: { kind: "aborted", failure: { code: "aborted" } },
    },
    {
      name: "a block heard twice",
      from: at("settled", { txHash: HASH, inBlock: true }),
      event: { kind: "included", txHash: HASH, inclusion: "failed" },
    },
    {
      name: "a second give-up",
      from: at("settled", { txHash: HASH, inBlock: false }),
      event: { kind: "included", txHash: HASH, inclusion: "unknown" },
    },
    {
      name: "another transaction's block once it gave up",
      from: at("settled", { txHash: HASH, inBlock: false }),
      event: { kind: "included", txHash: "0x02", inclusion: "mined" },
    },
  ] as { name: string; from?: EnginePayment; event: PaymentEvent }[])(
    "ignores $name",
    ({ from, event }) => {
      expect(paymentTransition(from, event, AT)).toBe(from)
    },
  )

  it("keeps the step a failure came in, and drops the step's own fields", () => {
    expect(
      paymentTransition(
        at("passkey"),
        { kind: "failed", failure: { code: "passkey.unasked" } },
        AT,
      ),
    ).toEqual({
      ...SEND,
      step: "failed",
      since: AT,
      during: "passkey",
      failure: { code: "passkey.unasked" },
    })
  })

  it("keeps Preparing while the sdk holds it for the last send's block, and times it again after", () => {
    const held = paymentTransition(at("preparing"), { kind: "lastSend", waiting: true }, AT)
    expect(held).toEqual({ ...SEND, step: "preparing", since: AT, waitsForLast: true })
    const released = paymentTransition(held, { kind: "lastSend", waiting: false }, AT + 9)
    expect(released).toEqual({ ...SEND, step: "preparing", since: AT + 9 })
    // The passkey's step clears it too, and a wait heard outside Preparing changes nothing.
    expect(paymentTransition(held, { kind: "asked" }, AT + 9)).toEqual({
      ...SEND,
      step: "passkey",
      since: AT + 9,
    })
    const proving = at("proving")
    expect(paymentTransition(proving, { kind: "lastSend", waiting: true }, AT)).toBe(proving)
  })

  it.each([
    { inclusion: "mined", ends: { step: "settled", txHash: HASH, inBlock: true } },
    {
      inclusion: "failed",
      ends: {
        step: "failed",
        during: "sent",
        failure: { code: "tx.failed", detail: expect.any(String) },
        txHash: HASH,
      },
    },
  ] as const)(
    "takes a transaction it gave up on as $inclusion, once it ends",
    ({ inclusion, ends }) => {
      const gaveUp = at("settled", { txHash: HASH, inBlock: false })
      const event = { kind: "included", txHash: HASH, inclusion } as const
      expect(paymentTransition(gaveUp, event, AT)).toEqual({ ...SEND, since: AT, ...ends })
    },
  )

  it.each(["preparing", "passkey"] as const)(
    "leaves no payment when the sheet closes during %s",
    (step) => {
      const closed = { kind: "aborted", failure: { code: "aborted" } } as const
      expect(paymentTransition(at(step), closed, AT)).toBeUndefined()
    },
  )

  it.each(["proving", "sending"] as const)(
    "fails a payment whose further signature is refused during %s",
    (step) => {
      const closed = { kind: "aborted", failure: { code: "aborted" } } as const
      expect(paymentTransition(at(step), closed, AT)).toEqual({
        ...SEND,
        step: "failed",
        since: AT,
        during: step,
        failure: { code: "aborted" },
      })
    },
  )
})

describe("payment stage", () => {
  it("times each step by the page's clock, and keeps the payment an ignored event finds", () => {
    let now = AT
    const stage = createPaymentStage(() => now)
    stage.hear({ kind: "begin", work: "createPaylink", amount: "3" })
    const begun = stage.payment.get()
    expect(begun).toEqual({ kind: "createPaylink", amount: "3", step: "preparing", since: AT })
    now += 5
    stage.hear({ kind: "proved" })
    expect(stage.payment.get()).toBe(begun)
    stage.hear({ kind: "asked" })
    expect(stage.payment.get()).toEqual({
      kind: "createPaylink",
      amount: "3",
      step: "passkey",
      since: AT + 5,
    })
  })

  it("keeps a paylink's link from its create's naming to the payment's end", () => {
    let now = AT
    const stage = createPaymentStage(() => now)
    const url = "https://wallet.test/link#p1"
    stage.hear({ kind: "begin", work: "createPaylink", amount: "3" })
    stage.hear({ kind: "linked", url })
    const named = stage.payment.get()
    expect(named).toEqual({ kind: "createPaylink", amount: "3", url, step: "preparing", since: AT })
    const events: PaymentEvent[] = [
      { kind: "asked" },
      { kind: "signed" },
      { kind: "proved" },
      { kind: "sent", txHash: HASH },
      { kind: "included", txHash: HASH, inclusion: "mined" },
    ]
    for (const event of events) {
      now += 1
      stage.hear(event)
      expect(stage.payment.get()).toMatchObject({ url, since: now })
    }
    expect(stage.payment.get()).toMatchObject({ step: "settled", inBlock: true })
  })

  it("keeps the link through a failure, and names none for a send or no payment", () => {
    const url = "https://wallet.test/link#p1"
    const link = {
      kind: "createPaylink",
      amount: "3",
      url,
      step: "proving",
      since: AT - 1,
    } as const
    expect(paymentTransition(link, { kind: "failed", failure: { code: "tx.failed" } }, AT)).toEqual(
      { ...link, step: "failed", since: AT, during: "proving", failure: { code: "tx.failed" } },
    )
    const send = at("preparing")
    expect(paymentTransition(send, { kind: "linked", url }, AT)).toBe(send)
    expect(paymentTransition(undefined, { kind: "linked", url }, AT)).toBeUndefined()
    const landed = { ...link, step: "settled", txHash: HASH, inBlock: true } as const
    expect(paymentTransition(landed, { kind: "linked", url: "other" }, AT)).toBe(landed)
  })
})
