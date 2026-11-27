/** Receive's visits: one per showing, and no event from an earlier one or about an old code applies. */
import { describe, expect, it } from "vitest"
import {
  createReceiveVisits,
  receiveVisitTransition,
  type ReceiveVisit,
  type ReceiveVisitEvent,
} from "../../../src/engine/transfers/receiveVisit"
import type { ReceiveCode } from "../../../src/engine/transfers/receiveCodes"

const code = (requestId: string) => ({ requestId } as ReceiveCode)
const shownA: ReceiveVisit = { id: 2, opened: "net.river", code: code("a") }

describe("receiveVisitTransition", () => {
  it.each<[string, ReceiveVisit, ReceiveVisitEvent, ReceiveVisit]>([
    ["a new visit starts with no code", shownA, { type: "start" }, { id: 3 }],
    [
      "a code from an earlier visit never shows",
      shownA,
      { type: "code", visit: 1, opened: "net.river", code: code("b") },
      shownA,
    ],
    [
      "a payment drops the code it paid",
      shownA,
      { type: "paid", visit: 2, requestId: "a" },
      { id: 2, opened: "net.river", paid: "a" },
    ],
    [
      "a payment of a code the visit no longer shows changes nothing",
      shownA,
      { type: "paid", visit: 2, requestId: "old" },
      shownA,
    ],
    [
      "a paid code never shows again",
      { id: 2, opened: "net.river", paid: "a" },
      { type: "code", visit: 2, opened: "net.river", code: code("a") },
      { id: 2, opened: "net.river", paid: "a" },
    ],
    [
      "the next code shows beside the receipt",
      { id: 2, opened: "net.river", paid: "a" },
      { type: "code", visit: 2, opened: "net.river", code: code("b") },
      { id: 2, opened: "net.river", code: code("b"), paid: "a" },
    ],
    [
      "leaving the receipt keeps the next code",
      { id: 2, opened: "net.river", code: code("b"), paid: "a" },
      { type: "receiptSeen", visit: 2 },
      { id: 2, opened: "net.river", code: code("b") },
    ],
  ])("%s", (_label, visit, event, next) => {
    expect(receiveVisitTransition(visit, event)).toEqual(next)
  })
})

describe("createReceiveVisits", () => {
  it("starts a visit when Receive is first read, and ends it when the last reader leaves", () => {
    const visits = createReceiveVisits()
    expect(visits.shown.get()).toBe(false)
    const offScreen = visits.visit.subscribe(() => {})
    const offTask = visits.visit.subscribe(() => {})
    expect(visits.visit.get()).toEqual({ id: 1 })
    expect(visits.shown.get()).toBe(true)
    visits.apply({ type: "code", visit: 1, opened: "net.river", code: code("a") })
    expect(visits.visit.get().code).toEqual(code("a"))
    offScreen()
    expect(visits.shown.get()).toBe(true)
    offTask()
    expect(visits.shown.get()).toBe(false)
    const again = visits.visit.subscribe(() => {})
    expect(visits.visit.get()).toEqual({ id: 2 })
    again()
  })
})
