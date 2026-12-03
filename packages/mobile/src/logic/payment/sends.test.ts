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
  sends.ask({ carries: true })
  payment.set(send("passkey"))
  assert.equal(sends.get()?.carried, undefined)
  payment.set(send("proving"))
  assert.equal(sends.get()?.carried, true)
})

test("Wallet carries a send the page replied it sent, whatever its steps showed", () => {
  const sends = followSends(store<EnginePayment>())
  sends.ask({ carries: true })
  sends.carry()
  assert.equal(sends.get()?.carried, true)
})

test("carries nothing for an earlier payment, a paylink's ask, or an ask the sheet dropped", () => {
  const payment = store<EnginePayment>()
  const sends = followSends(payment)
  payment.set(send("proving", Date.now() - 60_000))
  sends.ask({ carries: true })
  payment.set(send("proving", Date.now() - 60_000))
  assert.equal(sends.get()?.carried, undefined)

  sends.ask({ carries: false })
  payment.set(send("proving"))
  assert.equal(sends.get()?.carried, undefined)

  sends.clear()
  payment.set(send("proving"))
  assert.equal(sends.get(), undefined)
})
