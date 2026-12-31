import assert from "node:assert/strict"
import { test } from "node:test"
import { copy } from "../../../src/logic/savings/vaultDetails.copy.ts"
import { vaultFacts } from "../../../src/logic/savings/vaultDetails.ts"
import { fill } from "../../../src/logic/fill/fill.ts"

const words = { yieldFrom: "Sky governance", moveBack: "Any time", risk: "Low" }
const eta = "about 40 min"

test("a vault's details name its yield, when money can move back and how long, and its risk", () => {
  assert.deepEqual(vaultFacts(words, eta), [
    { label: copy.fact.yieldFrom, value: words.yieldFrom },
    { label: copy.fact.moveBack, value: fill(copy.moveBack, { when: words.moveBack, eta }) },
    { label: copy.fact.risk, value: words.risk },
  ])
})

test("Move back keeps the profile's words alone until the move's time is read", () => {
  assert.deepEqual(vaultFacts(words, undefined)[1], {
    label: copy.fact.moveBack,
    value: words.moveBack,
  })
})

test("a vault the profile words nothing for has no details", () => {
  assert.deepEqual(vaultFacts({}, eta), [])
})
