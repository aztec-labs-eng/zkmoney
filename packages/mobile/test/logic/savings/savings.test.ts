import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem, EngineSavingsLine } from "@obsidion/mobile-engine/protocol"
import {
  earnedFigure,
  savingsFigure,
  savingsMovable,
  savingsMoves,
  savingsRead,
} from "../../../src/logic/savings/savings.ts"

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

test("Savings' figure can still climb while the account's moves are read back", () => {
  const balance = { atomic: "12406800000", decimals: 6 }
  const savings = { shown: true, complete: true, balance, lines: [] }
  assert.equal(savingsRead(savings), true)
  assert.equal(savingsRead({ ...savings, rebuilding: true }), false)
  assert.equal(savingsFigure({ ...savings, rebuilding: true })?.complete, false)
})

test("a move opens once Savings lists a vault and this session read every vault", () => {
  const sky: EngineSavingsLine = { id: "fea-sky-v6", open: true, terms: [] }
  assert.equal(savingsMovable(undefined), false)
  assert.equal(savingsMovable({ shown: true, complete: false, lines: [sky] }), false)
  assert.equal(savingsMovable({ shown: false, complete: true, lines: [] }), false)
  assert.equal(savingsMovable({ shown: true, complete: true, lines: [sky] }), true)
  // The vaults' shares are read, so what they hold can move while other moves are read back.
  const rebuilding = { shown: true, complete: true, rebuilding: true as const, lines: [sky] }
  assert.equal(savingsMovable(rebuilding), true)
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

test("What Savings earned shows + over a gain, - under a loss and no sign at zero, green only for a gain", () => {
  assert.deepEqual(earnedFigure({ atomic: "46800000", decimals: 6 }), {
    text: "+$46.80",
    gain: true,
  })
  assert.deepEqual(earnedFigure({ atomic: "-1200000", decimals: 6 }), {
    text: "-$1.20",
    gain: false,
  })
  assert.deepEqual(earnedFigure({ atomic: "0", decimals: 6 }), { text: "$0.00", gain: false })
})
