import assert from "node:assert/strict"
import { test } from "node:test"
import { ratchet } from "./countBaseline.mjs"

const rows = ["a.ts effect 2", "b.ts getConfig 3  # ZKM-1778", "c.ts state 1"].join("\n") + "\n"

test("a count at or below its row passes; above it or unlisted fails", () => {
  const counts = new Map([
    ["a.ts effect", 2],
    ["b.ts getConfig", 4],
    ["d.ts effect", 1],
  ])
  assert.deepEqual(ratchet(rows, counts).hits, [
    "b.ts getConfig 4 (baseline 3)",
    "d.ts effect 1 (baseline 0)",
  ])
})

test("lowering only cuts rows to their count and drops rows at zero, keeping owners", () => {
  const counts = new Map([
    ["a.ts effect", 1],
    ["b.ts getConfig", 9],
    ["e.ts effect", 5],
  ])
  const { lowered, stale } = ratchet(rows, counts)
  assert.equal(lowered, "a.ts effect 1\nb.ts getConfig 3  # ZKM-1778\n")
  assert.equal(stale, 2)
})

test("an unchanged tree leaves the baseline as it is", () => {
  const counts = new Map([
    ["a.ts effect", 2],
    ["b.ts getConfig", 3],
    ["c.ts state", 1],
  ])
  assert.deepEqual(ratchet(rows, counts), { hits: [], lowered: rows, stale: 0 })
})

test("a row with no count, or a second row for its key, is a hit", () => {
  const bad = "a.ts effect x\nb.ts state 1\nb.ts state 5\n"
  const counts = new Map([
    ["a.ts effect", 99],
    ["b.ts state", 4],
  ])
  const { hits, lowered } = ratchet(bad, counts)
  assert.deepEqual(hits, [
    "malformed row a.ts effect x",
    "duplicate row b.ts state 5",
    "a.ts effect 99 (baseline 0)",
    "b.ts state 4 (baseline 1)",
  ])
  assert.equal(lowered, "b.ts state 1\n")
})
