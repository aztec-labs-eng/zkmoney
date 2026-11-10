#!/usr/bin/env node
/**
 * The web wallet's bench results as a collapsed section of its PR's description
 * (docs/web-wallet/performance.md).
 *
 *   node .github/scripts/perf-report.mjs <dir> <pr> <head sha> <profile url> <docs url>
 *     <dir>: bench-out/bench.json and bench-out/meta.json, and compare.json if the base has results
 */

import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

export const START = "<!-- perf-report:start -->"
export const END = "<!-- perf-report:end -->"

const FLOWS = { "send": "Send", "boot": "Boot", "sign-in": "Sign-in" }
const COLUMNS = {
  "ready": "Ready",
  "cpu": "CPU",
  "blocking": "Blocking",
  "peak-memory": "Peak memory",
  "rpc-calls": "RPC calls",
  "requests": "Requests",
}
const NOISE = { pct: 10, countPct: 5, ms: 50, z: 2 }

const show = (value, unit) => {
  if (unit === "ms") return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value} ms`
  return unit === "MB" ? `${value} MB` : `${value}`
}
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`

/** -1, 0 or 1: the change from the base is a fall past noise, within noise, or a rise past it. */
export function pastNoise(row) {
  if (row?.status !== "compared") return 0
  const change = row.pr - row.baseline
  const count = row.unit === "count"
  // A zero base has no percentage, so any change from it counts.
  const far =
    row.pct == null ? change !== 0 : Math.abs(row.pct) >= (count ? NOISE.countPct : NOISE.pct)
  const large = row.unit !== "ms" || Math.abs(change) >= NOISE.ms
  const certain = count || row.z == null || Math.abs(row.z) >= NOISE.z
  return far && large && certain ? Math.sign(change) : 0
}

/** `value (base, change)`, or the value alone when the base has none. */
function cell(m) {
  const value = show(m.value, m.unit)
  if (m.row?.status !== "compared") return value
  const pct = Math.round(m.row.pct ?? 0)
  const mark = ["▼", "", "▲"][pastNoise(m.row) + 1]
  const change = `${mark}${pct ? `${pct > 0 ? "+" : ""}${pct}%` : ""}`
  const parts = [show(Math.round(m.row.baseline), m.unit), change].filter(Boolean)
  return `${value} (${parts.join(", ")})`
}

const label = (name) => name.replace(/[-_]/g, " ")

/**
 * The comparison's row for a measure. ci3/bench_compare leaves out a measure whose base mean is 0,
 * as it has no percentage.
 */
function rowOf(measure, rows, compare) {
  if (!compare) return undefined
  const zero = { unit: measure.unit, pr: measure.value, baseline: 0, status: "compared", pct: null }
  return rows.get(measure.name) ?? zero
}

/** The section's markdown, from the bench results and, when the base has some, the comparison. */
export function renderReport({ bench, meta, compare, head, profileUrl, docsUrl }) {
  const at = `\`${head.slice(0, 10)}\``
  if (!bench)
    return `<details>\n<summary><b>Performance</b>: no results for ${at}</summary>\n</details>`
  const rows = new Map((compare?.benches ?? []).map((r) => [r.name, r]))
  const measures = new Map(bench.map((b) => [b.name, { ...b, row: rowOf(b, rows, compare) }]))
  const of = (flow, name) => measures.get(`web-wallet/${flow}/${name}`)
  const flows = Object.keys(FLOWS).filter((flow) => of(flow, "ready"))
  const rises = [...measures.values()].filter((m) => pastNoise(m.row) > 0).length

  const runs = plural(meta.runs, "run")
  const verdict = !compare
    ? "no base results to compare with yet"
    : rises
    ? `${plural(rises, "rise")} past noise ▲`
    : "no rise past noise"
  const branch = compare?.meta.baseline_branch.replace(/^origin\//, "")
  const baseRuns = compare && plural(compare.meta.baseline_runs, "run")
  const base = compare
    ? `against \`${branch}\` at ${compare.meta.merge_base.slice(0, 10)}, mean of ${baseRuns}`
    : "with no base results yet"
  const table = [
    `| Flow | ${Object.values(COLUMNS).join(" | ")} |`,
    `| --- |${" ---: |".repeat(Object.keys(COLUMNS).length)}`,
    ...flows.map((flow) => {
      const cells = Object.keys(COLUMNS).map((name) => of(flow, name))
      return `| ${FLOWS[flow]} | ${cells.map((m) => (m ? cell(m) : "–")).join(" | ")} |`
    }),
  ]
  const steps = flows.map((flow) => {
    const prefix = `web-wallet/${flow}/`
    const step = (kind) =>
      [...measures.values()]
        .filter((m) => m.name.startsWith(`${prefix}${kind}/`))
        .map((m) => ({ ...m, step: label(m.name.slice(prefix.length + kind.length + 1)) }))
    const points = step("at").sort((a, b) => a.value - b.value)
    return `${FLOWS[flow]}: ${[...points, ...step("phase")]
      .map((m) => `${m.step} ${cell(m)}`)
      .join(" · ")}`
  })
  return [
    "<details>",
    `<summary><b>Performance</b>: ${verdict}</summary>`,
    "",
    `Web wallet at ${at} in the E2E world (light node, fake proofs), median of ${runs}, ${base}. Report only.`,
    "",
    ...table,
    "",
    ...steps.map((line) => `- ${line}`),
    "",
    `<sub>Each value: this PR's median (the base's mean, the change; ▲▼ past noise). Ready: Send until the transaction mines, Boot and Sign-in until the balance settles and the history is loaded. <a href="${docsUrl}">What each measure is</a> · <a href="${profileUrl}">Traces and RPC calls by method</a></sub>`,
    "</details>",
  ].join("\n")
}

/** The `</details>` that closes the one opened at `from`, nested sections skipped. */
function closingDetails(text, from) {
  const tags = /<(\/?)details\b[^>]*>/gi
  tags.lastIndex = from
  let depth = 0
  for (let tag = tags.exec(text); tag; tag = tags.exec(text)) {
    depth += tag[1] ? -1 : 1
    if (depth === 0) return tag.index
  }
  return -1
}

const onItsLine = (marker) => new RegExp(`^${marker}$\\n?`, "gm")

/** Where the section is: its START line, and the end of its END marker. */
function sectionIn(body) {
  const start = body.search(onItsLine(START))
  const end = start < 0 ? -1 : body.slice(start).search(onItsLine(END))
  return end < 0 ? undefined : { start, end: start + end + END.length }
}

/** The description with the section where it was, else at the end of Technical, else at the end. */
export function placeReport(body, section) {
  const block = `${START}\n${section}\n${END}`
  const at = sectionIn(body)
  if (at) return body.slice(0, at.start) + block + body.slice(at.end)
  // A marker left without its pair is dropped, so a later run cannot pair it with a new one.
  const text = body.replace(onItsLine(`(${START}|${END})`), "")
  const technical = /<details>\s*<summary>\s*<h2>\s*Technical\s*<\/h2>\s*<\/summary>/i.exec(text)
  const close = technical ? closingDetails(text, technical.index) : -1
  if (close >= 0) return `${text.slice(0, close).trimEnd()}\n\n${block}\n\n${text.slice(close)}`
  return `${text.trimEnd()}\n\n${block}\n`
}

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined)

function main([dir, pr, head, profileUrl, docsUrl]) {
  const bench = readJson(join(dir, "bench-out/bench.json"))
  const body = execFileSync("gh", ["pr", "view", pr, "--json", "body", "-q", ".body"], {
    encoding: "utf8",
  }).replace(/\n$/, "")
  // With no results, only a section already there changes, so it shows no older head's numbers.
  if (!bench && !sectionIn(body)) return console.log("perf-report: no results and no section")
  const section = renderReport({
    bench,
    meta: readJson(join(dir, "bench-out/meta.json")),
    compare: readJson(join(dir, "compare.json")),
    head,
    profileUrl,
    docsUrl,
  })
  const next = placeReport(body, section)
  if (next === body) return console.log("perf-report: description up to date")
  const file = join(tmpdir(), `perf-report-${pr}.md`)
  writeFileSync(file, next)
  execFileSync("gh", ["pr", "edit", pr, "--body-file", file], { stdio: "inherit" })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2))
