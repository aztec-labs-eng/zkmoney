import assert from "node:assert/strict"
import { test } from "node:test"
import type { EnginePayment } from "./payment.ts"
import { followSends } from "./sends.ts"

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

const send = (step: "passkey" | "proving", since = Date.now()): EnginePayment => ({
  kind: "send",
  amount: "5",
  tag: "alex",
  since,
  step,
})

test("Wallet carries the pay sheet's send once its passkey answered", () => {
  const payment = store<EnginePayment>()
  const sends = followSends(payment)
  sends.ask("send")
  payment.set(send("passkey"))
  assert.equal(sends.get()?.carried, undefined)
  payment.set(send("proving"))
  assert.equal(sends.get()?.carried, true)
})

test("Wallet carries a send the page replied it sent, whatever its steps showed", () => {
  const sends = followSends(store<EnginePayment>())
  sends.ask("send")
  sends.carry()
  assert.equal(sends.get()?.carried, true)
})

test("carries nothing for an earlier payment, or an ask the sheet dropped", () => {
  const payment = store<EnginePayment>()
  const sends = followSends(payment)
  payment.set(send("proving", Date.now() - 60_000))
  sends.ask("send")
  payment.set(send("proving", Date.now() - 60_000))
  assert.equal(sends.get()?.carried, undefined)

  sends.clear()
  payment.set(send("proving"))
  assert.equal(sends.get(), undefined)
})

test("carries no payment of another kind, such as a paylink's cancel after the sheet closed", () => {
  const payment = store<EnginePayment>()
  const sends = followSends(payment)
  sends.ask("send")
  payment.set({ kind: "cancelPaylink", amount: "5", since: Date.now(), step: "proving" })
  assert.equal(sends.get()?.carried, undefined)
})
