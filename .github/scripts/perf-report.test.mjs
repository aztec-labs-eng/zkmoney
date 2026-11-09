import assert from "node:assert/strict"
import { test } from "node:test"
import { END, START, pastNoise, placeReport, renderReport } from "./perf-report.mjs"

const bench = [
  { name: "web-wallet/boot/ready", unit: "ms", value: 4210 },
  { name: "web-wallet/boot/cpu", unit: "ms", value: 9000 },
  { name: "web-wallet/boot/blocking", unit: "ms", value: 400 },
  { name: "web-wallet/boot/rpc-calls", unit: "count", value: 40 },
  { name: "web-wallet/boot/requests", unit: "count", value: 100 },
  { name: "web-wallet/boot/at/first-balance", unit: "ms", value: 3100 },
  { name: "web-wallet/send/ready", unit: "ms", value: 900 },
  { name: "web-wallet/send/phase/user_witgen", unit: "ms", value: 300 },
]
/** A compared row as ci3/bench_compare writes it: its base mean is never 0. */
const compared = (name, unit, baseline, pr, z = null) => ({
  name,
  unit,
  baseline,
  pr,
  status: "compared",
  pct: ((pr - baseline) / baseline) * 100,
  z,
})
const zeroBase = (unit, pr) => ({ unit, baseline: 0, pr, status: "compared", pct: null })

test("calls a change past noise only when it is large and certain enough", () => {
  const cases = [
    [compared("a", "ms", 1000, 1100, 2), 1],
    [compared("a", "ms", 1000, 900, -2), -1],
    [compared("a", "ms", 1000, 1100, 1.9), 0],
    [compared("a", "ms", 1000, 1099, 5), 0],
    // A one-run base has no spread to measure against.
    [compared("a", "ms", 1000, 1200), 1],
    [compared("a", "ms", 400, 449, 9), 0],
    [compared("a", "ms", 400, 450, 2), 1],
    [zeroBase("ms", 49), 0],
    [zeroBase("ms", 400), 1],
    [compared("a", "MB", 1000, 1100, 0.5), 0],
    [compared("a", "count", 100, 105, 0.5), 1],
    [compared("a", "count", 100, 104), 0],
    [zeroBase("count", 1), 1],
    [{ name: "a", unit: "ms", status: "only_in_pr", pr: 5 }, 0],
  ]
  for (const [row, expected] of cases) assert.equal(pastNoise(row), expected, JSON.stringify(row))
})

const report = (compare) =>
  renderReport({
    bench,
    meta: { runs: 5 },
    compare,
    head: "0123456789abcdef",
    profileUrl: "P",
    docsUrl: "D",
  })
const line = (text, start) => text.split("\n").find((l) => l.startsWith(start))
const base = { baseline_branch: "origin/main", merge_base: "abcdef1234567", baseline_runs: 1 }

test("shows each value with its base and change, and counts the rises past noise", () => {
  const text = report({
    meta: base,
    benches: [
      compared("web-wallet/boot/ready", "ms", 4087.4, 4210),
      compared("web-wallet/boot/cpu", "ms", 9000, 9000),
      compared("web-wallet/boot/rpc-calls", "count", 32, 40),
      compared("web-wallet/boot/requests", "count", 125, 100),
      compared("web-wallet/boot/at/first-balance", "ms", 3000, 3100),
      compared("web-wallet/send/phase/user_witgen", "ms", 290, 300),
      { name: "web-wallet/send/ready", unit: "ms", status: "only_in_pr", pr: 900 },
    ],
  })
  // The RPC calls' rise, and blocking's from a base of 0, which bench_compare leaves out.
  assert.match(line(text, "<summary>"), /\b2 rises\b.*▲/)
  assert.match(text, /`main` at abcdef1234,/)
  assert.equal(line(text, "| Send"), "| Send | 900 ms | – | – | – | – | – |")
  assert.equal(
    line(text, "| Boot"),
    "| Boot | 4.21 s (4.09 s, +3%) | 9.00 s (9.00 s) | 400 ms (0 ms, ▲) | – | 40 (32, ▲+25%) | 100 (125, ▼-20%) |",
  )
  assert.equal(line(text, "- Send"), "- Send: user witgen 300 ms (290 ms, +3%)")
  assert.equal(line(text, "- Boot"), "- Boot: first balance 3.10 s (3.00 s, +3%)")
})

test("shows bare values when the base has no results", () => {
  const text = report(undefined)
  const values = text.split("\n").filter((l) => l.startsWith("| ") || l.startsWith("- "))
  assert.doesNotMatch(values.join("\n"), /[▲▼%(]/)
  assert.equal(line(text, "| Boot"), "| Boot | 4.21 s | 9.00 s | 400 ms | – | 40 | 100 |")
})

test("names the head that has no results, and shows none of an older head's", () => {
  const text = renderReport({ head: "0123456789abcdef" })
  assert.match(text, /0123456789/)
  assert.doesNotMatch(text, /\|/)
})

const section = "REPORT"
const block = `${START}\n${section}\n${END}`

test("replaces its section where it is, else ends the Technical section, else ends the description", () => {
  const moved = `Intro\n\n${START}\nold\n${END}\n\nOutro`
  assert.equal(placeReport(moved, section), `Intro\n\n${block}\n\nOutro`)

  const technical = [
    "## Summary",
    "<details>",
    "<summary><h2>Technical</h2></summary>",
    "",
    "<details><summary>Inner</summary>x</details>",
    "",
    "</details>",
    "",
    "---",
  ].join("\n")
  const placed = placeReport(technical, section)
  assert.ok(placed.indexOf(block) > placed.indexOf("Inner</summary>x</details>"))
  assert.ok(placed.indexOf(block) < placed.lastIndexOf("</details>"))
  assert.equal(placeReport(placed, section), placed)

  assert.equal(placeReport("Just text", section), `Just text\n\n${block}\n`)
})

test("ignores markers quoted in prose, and drops a marker left without its pair", () => {
  const quoted = `It writes between \`${START}\` and \`${END}\`.`
  assert.equal(placeReport(quoted, section), `${quoted}\n\n${block}\n`)

  const once = placeReport(`Notes\n${START}\nkept`, section)
  assert.equal(once, `Notes\nkept\n\n${block}\n`)
  assert.equal(placeReport(once, section), once)

  const stray = `${END}\nNotes`
  const placed = placeReport(stray, section)
  assert.equal(placed, `Notes\n\n${block}\n`)
  assert.equal(placeReport(placed, section), placed)

  const strayFirst = `${END}\nx\n${START}\nold\n${END}\nOutro`
  const replaced = placeReport(strayFirst, section)
  assert.equal(replaced, `${END}\nx\n${block}\nOutro`)
  assert.equal(placeReport(replaced, section), replaced)
})
