import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { executedIntervals, mergeIntervals } from "../src/coverage-collector.js"
import { capture, executedFiles, merge } from "../src/coverage-map.mjs"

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
  assert.equal(map.captured, "t1")
})

test("the map's capture time moves only when a suite captured coverage", () => {
  const previous = { version: 1, branch: "next", captured: "t0", suites: {} }
  const uncaptured = { suites: { a: { status: "failed", captured: false } } }
  const map = merge({ previous, captures: [uncaptured], commit: "n", branch: "next", now: "t1" })
  assert.equal(map.captured, "t0")
  assert.equal(map.updated, "t1")
  assert.equal(
    merge({ previous: null, captures: [], commit: "n", branch: "next", now: "t1" }).captured,
    undefined,
  )
})

test("a map from another branch or version is not reused", () => {
  const previous = { version: 1, branch: "v6", suites: { a: { commit: "o", files: ["x.ts"] } } }
  assert.deepEqual(
    merge({ previous, captures: [], commit: "n", branch: "next", now: "t" }).suites,
    {},
  )
})

test("capture follows the bundle map and a package's dist map to executed src files", async () => {
  const root = mkdtempSync(join(tmpdir(), "coverage-map-"))
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  try {
    // Columns 0, 20 and 30 of the bundle come from src/a.ts, pkg/dist/c.js and src/b.ts.
    write("dist/assets/x.js", "x".repeat(40))
    write(
      "dist/assets/x.js.map",
      JSON.stringify({
        version: 3,
        sources: ["../../src/a.ts", "../../pkg/dist/c.js", "../../src/b.ts"],
        names: [],
        mappings: "AAAA,oBCAA,UCAA",
      }),
    )
    write("pkg/dist/c.js", "c")
    write(
      "pkg/dist/c.js.map",
      JSON.stringify({ version: 3, sources: ["../src/c.ts"], names: [], mappings: "AAAA" }),
    )
    for (const file of ["src/a.ts", "src/b.ts", "pkg/src/c.ts"]) write(file, "")
    write("results/s/result.json", JSON.stringify({ status: "passed" }))
    write(
      "results/s/coverage.json",
      JSON.stringify({
        scripts: {
          "http://localhost:5499/assets/x.js": [
            [0, 5],
            [20, 25],
          ],
          "http://localhost:5499/assets/unmapped.js": [[0, 1]],
        },
      }),
    )
    const result = await capture({ root, results: join(root, "results"), dist: join(root, "dist") })
    assert.deepEqual(result.suites.s, {
      status: "passed",
      captured: true,
      unmapped: 1,
      files: ["pkg/src/c.ts", "src/a.ts"],
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
