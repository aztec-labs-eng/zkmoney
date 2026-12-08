import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { percent, savingsFigure, savingsMoves } from "../../../src/logic/savings/savings.ts"

test("a yearly rate reads as a percent, rounded half up to its places", () => {
  const cases: [rate: string, digits: 1 | 2, shown: string][] = [
    ["45000000000000000", 1, "4.5%"],
    ["44600000000000000", 1, "4.5%"],
    ["47500000000000000", 2, "4.75%"],
    ["47500000000000000", 1, "4.8%"],
    ["40000000000000000", 2, "4.00%"],
    ["0", 1, "0.0%"],
    ["123450000000000000", 1, "12.3%"],
  ]
  for (const [rate, digits, shown] of cases) assert.equal(percent(rate, digits), shown, rate)
})

test("Savings' figure climbs until every vault is read, and is absent before its first", () => {
  const balance = { atomic: "12406800000", decimals: 6 }
  assert.equal(savingsFigure(undefined), undefined)
  assert.equal(savingsFigure({ shown: true, complete: false, lines: [] }), undefined)
  assert.deepEqual(savingsFigure({ shown: true, complete: false, balance, lines: [] }), {
    ...balance,
    complete: false,
  })
  assert.deepEqual(savingsFigure({ shown: true, complete: true, balance, lines: [] }), {
    ...balance,
    complete: true,
  })
})

test("Savings' page lists the newest moves alone, as many as it shows", () => {
  const base = { ts: 1, pending: false, title: "x", amount: "-$1.00", direction: "out" as const }
  const move = (id: string): ActivityItem => ({
    ...base,
    id,
    kind: "savingsMove",
    move: "in",
    state: "done",
    savings: { title: "Savings (USDS)", amount: "+$1.00" },
  })
  const send = (id: string): ActivityItem => ({
    ...base,
    id,
    kind: "transfer",
    state: "success",
    counterparty: { tag: "bob" },
  })
  const items = [send("s1"), move("m1"), send("s2"), move("m2"), move("m3"), move("m4")]
  assert.deepEqual(
    savingsMoves(items, 3).map(({ id }) => id),
    ["m1", "m2", "m3"],
  )
})
