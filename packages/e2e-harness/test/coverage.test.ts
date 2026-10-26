import assert from "node:assert/strict"
import { test } from "node:test"
import { executedIntervals, mergeIntervals } from "../src/coverage-collector.js"
import { executedFiles, merge } from "../src/coverage-map.mjs"

const range = (startOffset: number, endOffset: number, count: number) => ({
  startOffset,
  endOffset,
  count,
})

test("an uncalled function inside executed code is not executed", () => {
  const functions = [
    { ranges: [range(0, 100, 1)] },
    { ranges: [range(10, 30, 0)] },
    { ranges: [range(40, 60, 1)] },
    { ranges: [range(45, 50, 0)] },
  ]
  assert.deepEqual(executedIntervals(functions), [
    [0, 10],
    [30, 45],
    [50, 100],
  ])
})

test("code reached only inside an uncalled script is not executed", () => {
  assert.deepEqual(executedIntervals([{ ranges: [range(0, 50, 0)] }]), [])
})

test("intervals from separate coverage takes merge", () => {
  assert.deepEqual(
    mergeIntervals(
      [
        [0, 10],
        [20, 30],
      ],
      [
        [5, 22],
        [40, 50],
      ],
    ),
    [
      [0, 30],
      [40, 50],
    ],
  )
})

test("a file counts when one of its segments starts in executed code", () => {
  const segments = {
    files: ["a.ts", "b.ts", "c.ts"],
    offsets: [0, 12, 25, 40],
    owners: [0, 1, 2, 0],
  }
  assert.deepEqual([...executedFiles(segments, [[10, 20]])], ["b.ts"])
  assert.deepEqual(
    [
      ...executedFiles(segments, [
        [0, 1],
        [39, 41],
      ]),
    ],
    ["a.ts"],
  )
})

test("a passed suite replaces its entry; a failed one only adds files", () => {
  const previous = {
    version: 1,
    branch: "next",
    suites: {
      a: { commit: "old", captured: "t0", files: ["x.ts", "y.ts"] },
      b: { commit: "old", captured: "t0", files: ["x.ts"] },
      c: { commit: "old", captured: "t0", files: ["z.ts"] },
    },
  }
  const map = merge({
    previous,
    captures: [
      {
        suites: {
          a: { status: "passed", captured: true, files: ["x.ts"] },
          b: { status: "failed", captured: true, files: ["w.ts"] },
          c: { status: "passed", captured: false },
          d: { status: "failed", captured: true, files: ["v.ts"] },
        },
      },
    ],
    commit: "new",
    branch: "next",
    now: "t1",
  })
  assert.deepEqual(map.suites.a, { commit: "new", captured: "t1", files: ["x.ts"] })
  assert.deepEqual(map.suites.b, { commit: "old", captured: "t0", files: ["w.ts", "x.ts"] })
  assert.deepEqual(map.suites.c, previous.suites.c)
  assert.equal(map.suites.d, undefined)
  assert.deepEqual(map.lastRun, { a: "passed", b: "failed", c: "uncaptured", d: "failed" })
})

test("a map from another branch or version is not reused", () => {
  const previous = { version: 1, branch: "v6", suites: { a: { commit: "o", files: ["x.ts"] } } }
  assert.deepEqual(
    merge({ previous, captures: [], commit: "n", branch: "next", now: "t" }).suites,
    {},
  )
})
