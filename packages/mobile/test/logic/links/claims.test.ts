import assert from "node:assert/strict"
import { test } from "node:test"
import type { LinkClaim } from "@obsidion/mobile-engine/protocol"
import type { EnginePayment } from "../../../src/logic/payment/payment.ts"
import { followClaims } from "../../../src/logic/links/claims.ts"
import { createLinks } from "../../../src/logic/links/links.ts"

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

const RUNNING: LinkClaim = {
  id: "l1",
  reading: false,
  status: "unclaimed",
  signedIn: true,
  open: true,
  claim: { state: "running" },
}
const claim = (step: "passkey" | "proving", since = Date.now()): EnginePayment => ({
  kind: "claimPaylink",
  amount: "25",
  since,
  step,
})

function phone() {
  const dropped: string[] = []
  const links = createLinks(
    (id) => dropped.push(id),
    () => {},
  )
  const claims = store<LinkClaim>()
  const payment = store<EnginePayment>()
  followClaims(claims, payment, links)
  /** A claim of l1 that Wallet carries. */
  const carry = () => {
    links.show({ kind: "paylink", id: "l1" })
    claims.set(RUNNING)
    payment.set(claim("proving"))
  }
  return { links, claims, payment, dropped, carry }
}

test("Wallet carries a claim once its passkey answered, and the page keeps its link", () => {
  const { links, claims, payment, dropped } = phone()
  links.show({ kind: "paylink", id: "l1" })
  claims.set(RUNNING)
  payment.set(claim("passkey"))
  assert.equal(links.get()?.carried, undefined)
  payment.set(claim("proving"))
  assert.equal(links.get()?.carried, true)
  assert.deepEqual(dropped, [])
})

test("an earlier claim's payment carries nothing", () => {
  const { links, claims, payment } = phone()
  payment.set(claim("proving", Date.now() - 60_000))
  links.show({ kind: "paylink", id: "l1" })
  claims.set(RUNNING)
  payment.set(claim("proving", Date.now() - 60_000))
  assert.equal(links.get()?.carried, undefined)
})

test("drops a carried claim's link once a block has it, or another payment starts", () => {
  const landed = phone()
  landed.carry()
  landed.payment.set({ ...claim("proving"), step: "settled", txHash: "0x1", inBlock: true })
  assert.equal(landed.links.get(), undefined)
  assert.deepEqual(landed.dropped, ["l1"])

  const next = phone()
  next.carry()
  next.payment.set({ kind: "send", amount: "5", tag: "alex", since: Date.now(), step: "proving" })
  assert.deepEqual(next.dropped, ["l1"])
})

test("keeps a failed claim's link, for Try again", () => {
  const { links, payment, dropped, carry } = phone()
  carry()
  payment.set({
    ...claim("proving"),
    step: "failed",
    during: "proving",
    failure: { code: "unknown" },
  })
  assert.equal(links.get()?.carried, true)
  assert.deepEqual(dropped, [])
})

test("keeps a carried claim's link while the node still holds it unconfirmed", () => {
  const { links, payment, dropped, carry } = phone()
  carry()
  payment.set({ ...claim("proving"), step: "settled", txHash: "0x1", inBlock: false })
  assert.equal(links.get()?.carried, true)
  assert.deepEqual(dropped, [])
})

test("Try again shows the sheet on a claim the page still calls sent after it failed", () => {
  const { links, claims, payment, carry } = phone()
  carry()
  claims.set({ ...RUNNING, claim: { state: "sent" } })
  payment.set({
    ...claim("proving"),
    step: "failed",
    during: "sent",
    failure: { code: "tx.failed" },
    txHash: "0x1",
  })
  links.show({ kind: "paylink", id: "l1" })
  assert.equal(links.get()?.carried, undefined)
})
