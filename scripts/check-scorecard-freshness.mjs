#!/usr/bin/env node
/**
 * Drift guard between the scorecards and Linear.
 *
 * A `tracked: [ULT-123](…)` link on a scorecard check means "work in flight".
 * When that issue reaches a Done or Canceled state, the card owner is supposed
 * to record the outcome (new value/status) and remove the link — so a link to
 * a closed issue is stale by definition. See scorecards/README.md
 * ("Filling out a card").
 *
 * Extracts every tracked: link from the scorecard set, queries Linear for each
 * issue's workflow state (read-only, LINEAR_API_KEY), and exits 1 listing the
 * stale ones. Exits 0 with a note when the scorecard set or its links don't
 * exist yet, so this can land ahead of the docs PRs that introduce them.
 *
 * `--list` prints the extracted links without calling Linear (offline check).
 * SCORECARDS_DIR overrides the directory (testing).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const CANDIDATE_DIRS = ["scorecards", "docs/scorecards"]
const LINK_RE = /tracked:\s*\[([A-Z][A-Z0-9]*-\d+)\]/g
const CLOSED_STATE_TYPES = new Set(["completed", "canceled"])

const dir = process.env.SCORECARDS_DIR ?? CANDIDATE_DIRS.find(existsSync)
if (!dir || !existsSync(dir)) {
  console.log("No scorecards directory found — nothing to check.")
  process.exit(0)
}

const refs = []
for (const name of readdirSync(dir).filter((n) => n.endsWith(".md"))) {
  const path = join(dir, name)
  const text = readFileSync(path, "utf8")
  for (const match of text.matchAll(LINK_RE)) {
    const line = text.slice(0, match.index).split("\n").length
    refs.push({ path, line, id: match[1] })
  }
}

if (refs.length === 0) {
  console.log(`No tracked: links under ${dir}/ — nothing to check.`)
  process.exit(0)
}

if (process.argv.includes("--list")) {
  for (const ref of refs) console.log(`${ref.path}:${ref.line} ${ref.id}`)
  process.exit(0)
}

const apiKey = process.env.LINEAR_API_KEY
if (!apiKey) {
  // A scheduled run without the secret is a misconfiguration and must be loud.
  // PR runs may legitimately lack it (fork PRs don't receive secrets).
  const scheduled = process.env.GITHUB_EVENT_NAME === "schedule"
  console.log(`LINEAR_API_KEY is not set — ${scheduled ? "failing (scheduled run)" : "skipping"}.`)
  process.exit(scheduled ? 1 : 0)
}

// One query per team key (identifiers are "<TEAM>-<number>").
const numbersByTeam = new Map()
for (const { id } of refs) {
  const [teamKey, number] = id.split("-")
  if (!numbersByTeam.has(teamKey)) numbersByTeam.set(teamKey, new Set())
  numbersByTeam.get(teamKey).add(Number(number))
}

const states = new Map()
for (const [teamKey, numbers] of numbersByTeam) {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: apiKey },
    body: JSON.stringify({
      query: `query($teamKey: String!, $numbers: [Float!]) {
        issues(filter: { team: { key: { eq: $teamKey } }, number: { in: $numbers } }, first: 250) {
          nodes { identifier state { name type } }
        }
      }`,
      variables: { teamKey, numbers: [...numbers] },
    }),
  })
  if (!res.ok) {
    console.error(`Linear API HTTP ${res.status}: ${await res.text()}`)
    process.exit(1)
  }
  const body = await res.json()
  if (body.errors) {
    console.error(`Linear API errors: ${JSON.stringify(body.errors)}`)
    process.exit(1)
  }
  for (const node of body.data.issues.nodes) states.set(node.identifier, node.state)
}

let stale = 0
for (const { path, line, id } of refs) {
  const state = states.get(id)
  if (!state) {
    console.error(`STALE ${path}:${line} — ${id} not found in Linear (deleted, or the key lacks access)`)
    stale++
  } else if (CLOSED_STATE_TYPES.has(state.type)) {
    console.error(
      `STALE ${path}:${line} — ${id} is ${state.name}. Record the outcome on the card (value/status) and remove the link.`,
    )
    stale++
  }
}

if (stale > 0) {
  console.error(`\n${stale} stale tracked: link(s) of ${refs.length}.`)
  process.exit(1)
}
console.log(`All ${refs.length} tracked: links point at open Linear issues.`)
