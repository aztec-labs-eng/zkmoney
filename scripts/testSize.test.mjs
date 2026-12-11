import assert from "node:assert/strict"
import { test } from "node:test"
import { countLines, oversizedTests } from "./testSize.mjs"

/** The files oversizedTests flags for diff rows, given line counts at the base and at HEAD. */
const flagged = (rows, base, head) =>
  oversizedTests(
    rows,
    (f) => base[f],
    (f) => head[f],
  ).map((o) => o.file)

test("a test file the change adds or grows past 600 lines fails", () => {
  const base = { "packages/a/test/old.test.ts": 900, "packages/a/test/small.test.ts": 100 }
  const head = {
    "packages/a/test/new.test.ts": 601,
    "packages/a/test/small.test.ts": 601,
    "packages/a/test/old.test.ts": 901,
  }
  assert.deepEqual(
    flagged(
      Object.keys(head).map((f) => `${f in base ? "M" : "A"}\t${f}`),
      base,
      head,
    ),
    ["packages/a/test/new.test.ts", "packages/a/test/small.test.ts", "packages/a/test/old.test.ts"],
  )
})

test("an old long test file may shrink or move, and other files have no cap", () => {
  const base = { "packages/a/test/old.test.ts": 900, "packages/a/test/from.test.ts": 700 }
  const head = {
    "packages/a/test/old.test.ts": 850,
    "packages/a/test/to.test.ts": 700,
    "packages/a/test/fixtures.ts": 2000,
    "packages/a/src/big.ts": 2000,
  }
  const rows = [
    "M\tpackages/a/test/old.test.ts",
    "R100\tpackages/a/test/from.test.ts\tpackages/a/test/to.test.ts",
    "A\tpackages/a/test/fixtures.ts",
    "M\tpackages/a/src/big.ts",
    "D\tpackages/a/test/gone.test.ts",
  ]
  assert.deepEqual(flagged(rows, base, head), [])
})

test("lines count as wc -l counts them", () => {
  assert.equal(countLines(""), 0)
  assert.equal(countLines("a\nb\n"), 2)
  assert.equal(countLines("a\nb"), 2)
})
