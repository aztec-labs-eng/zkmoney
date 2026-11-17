import assert from "node:assert/strict"
import { test } from "node:test"
import type { DepositAddress, DepositCoin, DepositLimits } from "@obsidion/mobile-engine/protocol"
import { fill } from "../fill/fill.ts"
import { clock } from "../time/time.ts"
import { copy } from "./deposit.copy.ts"
import {
  capacityNote,
  closedNote,
  coinAmount,
  depositStatus,
  limitRows,
  swapNote,
  watchLine,
} from "./deposit.ts"

const USD = (dollars: string) => ({ atomic: `${dollars}000000`, decimals: 6, token: "0xusd" })
const READY: DepositAddress = {
  address: "0xabc",
  name: "alice.zk.money",
  source: "pool",
  phase: "ready",
}
const USDC: DepositCoin = {
  token: "0xusd",
  symbol: "USDC",
  decimals: 6,
  settlesIn: "0xusd",
  swapped: false,
}
const WETH: DepositCoin = {
  token: "0xeth",
  symbol: "WETH",
  decimals: 18,
  settlesIn: "0xusd",
  swapped: true,
}

test("a coin amount keeps the coin's own units, grouped and cut to six places", () => {
  assert.equal(coinAmount({ atomic: "1250500000", decimals: 6 }, "USDC"), "1,250.5 USDC")
  assert.equal(coinAmount({ atomic: "1000000000000000000", decimals: 18 }, "WETH"), "1 WETH")
  assert.equal(coinAmount({ atomic: "123456789", decimals: 18 }, "WETH"), "0 WETH")
  assert.equal(coinAmount({ atomic: "1234567890123", decimals: 18 }, "WETH"), "0.000001 WETH")
})

test("an open or unread verdict closes nothing, and every other one says why", () => {
  assert.equal(closedNote(undefined), undefined)
  assert.equal(closedNote("open"), undefined)
  assert.equal(closedNote("name"), copy.closed.name)
  assert.equal(closedNote("home"), copy.closed.home)
  assert.equal(closedNote("upgrade"), copy.closed.upgrade)
  assert.equal(closedNote("registering"), copy.closed.other)
})

test("a watched address says what it holds and when it was read", () => {
  const held = fill(copy.watch.held, { amount: "$0.00" })
  assert.equal(watchLine(undefined), undefined)
  assert.equal(watchLine({ held: USD("0") }), `${held} · ${copy.watch.reading}`)
  assert.equal(
    watchLine({ held: USD("0"), readAt: 1_700_000_000_000 }),
    `${held} · ${fill(copy.watch.checked, { time: clock(1_700_000_000_000) })}`,
  )
  assert.equal(
    watchLine({ held: USD("0"), readAt: 1, failed: true }),
    `${held} · ${copy.watch.failed}`,
  )
})

test("a ready address waits for funds, with its last read once watched", () => {
  const status = depositStatus(READY, { held: USD("0"), readAt: 5 })
  assert.equal(status.badge.label, copy.badge.awaiting)
  assert.equal(status.title, copy.ready.title)
  assert.equal(status.watch, watchLine({ held: USD("0"), readAt: 5 }))
  assert.equal(depositStatus(READY).watch, undefined)
})

test("spotted funds say what reaches the balance, and when", () => {
  const spotted: DepositAddress = { ...READY, phase: "spotted", spotted: USD("25") }
  const plain = depositStatus({ ...spotted, arriving: USD("24"), arrivalMinutes: 3 })
  assert.equal(plain.badge.label, copy.badge.arriving)
  assert.equal(plain.title, fill(copy.spotted.title, { amount: "$25.00" }))
  assert.equal(
    plain.line,
    fill(copy.spotted.arriving, {
      amount: "$24.00",
      arrival: fill(copy.arrival.minutes, { minutes: "3" }),
    }),
  )
  assert.equal(plain.note, undefined)
  assert.equal(depositStatus(spotted).line, fill(copy.spotted.sent, { arrival: copy.arrival.few }))
  assert.equal(depositStatus({ ...spotted, spotted: undefined }).title, copy.spotted.titleUnread)
})

test("spotted funds over a limit or the capacity say why they wait", () => {
  const spotted: DepositAddress = { ...READY, phase: "spotted", spotted: USD("9000") }
  const limit = depositStatus({ ...spotted, problem: "limit" })
  assert.deepEqual(limit.badge, { label: copy.badge.limit, tone: "failed" })
  assert.equal(limit.line, copy.spotted.limit)
  const capacity = depositStatus({ ...spotted, problem: "capacity" })
  assert.equal(capacity.badge.label, copy.badge.capacity)
  assert.equal(capacity.line, fill(copy.spotted.capacity, { arrival: copy.arrival.few }))
})

test("funds at an address still publishing say they wait for it", () => {
  const spotted: DepositAddress = { ...READY, phase: "spotted", broadcast: { state: "proving" } }
  assert.equal(depositStatus(spotted).note, copy.spotted.publishing)
  assert.equal(depositStatus({ ...spotted, broadcast: { state: "landed" } }).note, undefined)
})

test("arrived funds name what the balance received", () => {
  const arrived = depositStatus({
    ...READY,
    phase: "arrived",
    spotted: USD("25"),
    arrived: USD("24"),
  })
  assert.deepEqual(arrived.badge, { label: copy.badge.arrived, tone: "paid" })
  assert.equal(arrived.title, fill(copy.arrived.title, { amount: "$24.00" }))
  assert.equal(depositStatus({ ...READY, phase: "arrived" }).title, copy.arrived.titleUnread)
})

test("the limits read in the coin's units, with the fee settled", () => {
  const limits: DepositLimits = {
    token: "0xusd",
    minimum: { atomic: "1000000", decimals: 6 },
    limitNow: { atomic: "5000000000", decimals: 6 },
    fee: { atomic: "250000", decimals: 6 },
    arrivalMinutes: 4,
    capacity: "ok",
  }
  assert.deepEqual(limitRows(limits, USDC), [
    [copy.limits.minimum, "1 USDC"],
    [copy.limits.now, "5,000 USDC"],
    [copy.limits.fee, "$0.25"],
    [copy.limits.arrival, fill(copy.limits.arrivalMinutes, { minutes: "4" })],
  ])
  const unread = limitRows(
    { ...limits, limitNow: undefined, fee: undefined, arrivalMinutes: undefined },
    USDC,
  )
  assert.deepEqual(unread.map(([, value]) => value).slice(1), [
    copy.limits.checking,
    copy.limits.checking,
    copy.limits.arrivalFew,
  ])
})

test("capacity that is empty, low or unread warns, and capacity that fits doesn't", () => {
  const at = (capacity: DepositLimits["capacity"]): DepositLimits => ({
    token: "0xusd",
    minimum: { atomic: "1", decimals: 6 },
    capacity,
  })
  assert.equal(capacityNote(undefined), undefined)
  assert.equal(capacityNote(at("ok")), undefined)
  assert.equal(capacityNote(at("checking")), undefined)
  assert.equal(capacityNote(at("none")), copy.capacity.none)
  assert.equal(capacityNote(at("low")), copy.capacity.low)
  assert.equal(capacityNote(at("unknown")), copy.capacity.unknown)
})

test("a swapped coin names what it becomes", () => {
  assert.equal(swapNote(USDC, [USDC, WETH]), undefined)
  assert.equal(swapNote(WETH, [USDC, WETH]), fill(copy.swapped, { coin: "WETH", into: "USDC" }))
  assert.equal(swapNote(WETH, [WETH]), undefined)
})
