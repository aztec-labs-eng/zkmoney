// A count ratchet for slice-check: a baseline row is `<key> <n>`, then optionally `  # <owner>`.
// Tests: `node --test scripts/countBaseline.test.mjs`.
import { readFileSync, writeFileSync } from "node:fs"

// A row whose count is no number, or a second row for one key, is a hit; a duplicate keeps the
// lower count.
function parse(rows, hits) {
  const baseline = new Map()
  for (const row of rows.split("\n").filter(Boolean)) {
    const [entry, owner] = row.split("  # ")
    const at = entry.lastIndexOf(" ")
    const [key, count] = [entry.slice(0, at), entry.slice(at + 1)]
    if (!/^\d+$/.test(count)) hits.push(`malformed row ${row}`)
    else if (baseline.has(key)) {
      hits.push(`duplicate row ${row}`)
      baseline.get(key).n = Math.min(baseline.get(key).n, Number(count))
    } else baseline.set(key, { n: Number(count), owner })
  }
  return baseline
}

/**
 * Checks `counts` (key to n, n > 0) against the baseline `rows`. A key the baseline does not list,
 * or a count above its row, is a hit, and so is a bad row. `lowered` is the baseline with each row cut to its count and
 * rows at 0 dropped: it never adds a row or raises one. `stale` counts the rows it would cut.
 */
export function ratchet(rows, counts) {
  const hits = []
  const baseline = parse(rows, hits)
  for (const [key, n] of [...counts].sort()) {
    const listed = baseline.get(key)?.n ?? 0
    if (n > listed) hits.push(`${key} ${n} (baseline ${listed})`)
  }
  let stale = 0
  const kept = []
  for (const [key, { n, owner }] of baseline) {
    const now = Math.min(n, counts.get(key) ?? 0)
    if (now < n) stale++
    if (now > 0) kept.push(`${key} ${now}${owner ? `  # ${owner}` : ""}`)
  }
  const lowered = kept.sort().join("\n") + (kept.length > 0 ? "\n" : "")
  return { hits, lowered, stale }
}

/** `ratchet` over the baseline at `file`; with `flag` on the command line, writes `lowered`. */
export function checkCounts(file, counts, flag) {
  const { hits, lowered, stale } = ratchet(readFileSync(file, "utf8"), counts)
  if (process.argv.includes(flag)) writeFileSync(file, lowered)
  else if (stale > 0)
    console.log(
      `slice-check: ${stale} rows in ${file} are above their count; lower them with ${flag}`,
    )
  return hits
}
