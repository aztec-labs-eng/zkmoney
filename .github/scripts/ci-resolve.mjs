#!/usr/bin/env node
/**
 * Decides which CI jobs a change needs, from the tables in ci-graph.mjs.
 *
 * Emits a decision record, not a set of booleans: every job that runs carries the changed path
 * that booked it and the chain of deps it travelled. The gate reconciles what reported against
 * that record, so a job that silently fails to start is a failure rather than a pass.
 *
 * Two entry points: the default export for actions/github-script, and a CLI —
 *   git diff --name-only origin/next... | node .github/scripts/ci-resolve.mjs
 */

import { pathToFileURL } from "node:url"

import { CI_LEAVES, CI_UNITS, WORKSPACE_UNITS } from "./ci-graph.generated.mjs"
import { ALIASES, BLAST, DECLARED_UNITS, EXTRA_DEPS, JOBS, PAGE_BUDGET } from "./ci-graph.mjs"

/** The changed set could not be read, or a path belongs to no unit. Both fail open. */
export const UNRESOLVED = "<unresolved>"

// ── Build the graph ─────────────────────────────────────────────────────────────────────────

const units = new Map()
const add = (id, paths = [], deps = []) => {
  const u = units.get(id) ?? { id, paths: [], deps: new Set() }
  u.paths.push(...paths)
  deps.forEach((d) => u.deps.add(d))
  units.set(id, u)
}

for (const [id, u] of Object.entries(WORKSPACE_UNITS)) add(id, [`${id}/`], u.deps)
for (const s of CI_LEAVES) add(s, [s])
for (const [id, u] of Object.entries(CI_UNITS))
  add(id, [id.endsWith(".yml") ? id : `${id}/`], u.deps)
for (const [id, u] of Object.entries(DECLARED_UNITS)) {
  add(id, u.paths ?? [`${id}/`])
  for (const parent of [u.partOf ?? []].flat()) add(parent, [], [id])
}
for (const e of EXTRA_DEPS) add(e.unit, [], e.deps)
add(UNRESOLVED)

/** A dep naming a unit that does not exist would silently never fire. */
export const danglingDeps = () =>
  [...units.values()].flatMap((u) =>
    [...u.deps].filter((d) => !units.has(d)).map((d) => `${u.id} -> ${d}`),
  )

// ── Classify a path ─────────────────────────────────────────────────────────────────────────

const matchers = [...units.values()].flatMap((u) =>
  u.paths.map((p) =>
    p.startsWith("*.")
      ? { unit: u.id, hit: (f) => f.endsWith(p.slice(1)), rank: 1e8 }
      : p.endsWith("/")
      ? { unit: u.id, hit: (f) => f.startsWith(p), rank: p.length }
      : { unit: u.id, hit: (f) => f === p, rank: 1e9 },
  ),
)

export function classify(path) {
  let best
  for (const m of matchers) if (m.hit(path) && (!best || m.rank > best.rank)) best = m
  return best?.unit ?? UNRESOLVED
}

// ── Walk ────────────────────────────────────────────────────────────────────────────────────

const reach = new Map()
/** Everything a job's needs pull in, each mapped to the dep that pulled it — that is the witness. */
function reachable(job) {
  if (reach.has(job)) return reach.get(job)
  const seeds = [...(JOBS[job].needs ?? [])]
  if (JOBS[job].workflow) seeds.push(JOBS[job].workflow)
  const from = new Map(seeds.map((s) => [s, null]))
  const queue = [...seeds]
  while (queue.length) {
    const cur = queue.shift()
    for (const d of units.get(cur)?.deps ?? []) if (!from.has(d)) from.set(d, cur), queue.push(d)
  }
  reach.set(job, from)
  return from
}

const trail = (from, unit) => {
  const out = []
  for (let u = unit; u != null; u = from.get(u)) out.push(u)
  return out.reverse()
}

// ── Decide ──────────────────────────────────────────────────────────────────────────────────

/** @param {string[]} rawFiles changed paths, or [UNRESOLVED] @returns {Record<string, object>} */
export function decide(rawFiles) {
  const files =
    rawFiles.includes(UNRESOLVED) || rawFiles.length >= PAGE_BUDGET ? [UNRESOLVED] : rawFiles

  const changed = new Map()
  for (const f of files) {
    const u = f === UNRESOLVED ? UNRESOLVED : classify(f)
    if (!changed.has(u)) changed.set(u, f)
  }

  const record = {}
  for (const [job, spec] of Object.entries(JOBS)) {
    if (spec.runsWithAny) continue
    let why

    for (const [unit, blast] of Object.entries(BLAST)) {
      if (!changed.has(unit)) continue
      const hits =
        blast.jobs === "*" ? !(blast.except ?? []).includes(job) : blast.jobs.includes(job)
      if (hits) why = { run: true, path: changed.get(unit), via: [unit] }
    }

    if (!why && spec.needsAnyIn) {
      const path = files.find((f) => f.startsWith(spec.needsAnyIn))
      if (path) why = { run: true, path, via: [spec.needsAnyIn] }
    }

    if (!why && spec.needs) {
      const from = reachable(job)
      for (const [unit, path] of changed)
        if (from.has(unit)) {
          why = { run: true, path, via: trail(from, unit) }
          break
        }
    }
    record[job] = why ?? { run: false }
  }

  // Fan-in jobs publish an artifact the others consume, so they follow their dependents.
  for (const [job, spec] of Object.entries(JOBS)) {
    if (!spec.runsWithAny) continue
    const trigger = spec.runsWithAny.find((d) => record[d]?.run)
    record[job] = trigger
      ? { run: true, path: record[trigger].path, via: [trigger] }
      : { run: false }
  }
  return record
}

/** Legacy flag names, each true when any job behind it runs. */
export const aliasFlags = (record) =>
  Object.fromEntries(
    Object.entries(ALIASES).map(([f, jobs]) => [f, jobs.some((j) => record[j].run)]),
  )

// ── IO ──────────────────────────────────────────────────────────────────────────────────────

/**
 * pull_request: every file in the PR. push: every file across the whole pushed range — `next`
 * allows rebase merges, which push N commits, and comparing only the tip misses the first N-1.
 */
export async function listChangedFiles({ github, context }) {
  if (context.eventName === "pull_request") {
    const items = await github.paginate(github.rest.pulls.listFiles, {
      owner: context.repo.owner,
      repo: context.repo.repo,
      pull_number: context.payload.pull_request.number,
      per_page: 100,
    })
    return items.map((f) => f.filename)
  }

  const before = context.payload.before
  try {
    if (!before || /^0+$/.test(before)) throw new Error("no before SHA")
    const { data } = await github.rest.repos.compareCommitsWithBasehead({
      owner: context.repo.owner,
      repo: context.repo.repo,
      basehead: `${before}...${context.payload.after}`,
    })
    return (data.files || []).map((f) => f.filename)
  } catch {
    return [UNRESOLVED]
  }
}

/** Output key for a job id — `sandbox/web-wallet-e2e` cannot be an Actions output name. */
export const outputKey = (job) => job.replace(/[^a-z0-9]+/gi, "_")

const summarise = (record) =>
  Object.entries(record)
    .filter(([, v]) => v.run)
    .map(
      ([job, v]) => `| \`${job}\` | \`${v.path}\` | ${v.via.map((u) => `\`${u}\``).join(" → ")} |`,
    )
    .join("\n")

/** github-script entry point. */
export default async function detect({ github, context, core }) {
  const record = decide(await listChangedFiles({ github, context }))

  for (const [job, v] of Object.entries(record)) core.setOutput(outputKey(job), String(v.run))
  for (const [flag, on] of Object.entries(aliasFlags(record))) core.setOutput(flag, String(on))
  core.setOutput("record", JSON.stringify(record))

  const running = Object.entries(record).filter(([, v]) => v.run)
  core.info(`${running.length}/${Object.keys(record).length} jobs booked`)
  await core.summary
    .addHeading("CI plan", 3)
    .addRaw(
      running.length
        ? `| Job | Booked by | Via |\n| --- | --- | --- |\n${summarise(record)}\n`
        : "Nothing to run.\n",
    )
    .write()
  return record
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let files = process.argv.slice(2)
  if (!files.length) {
    let buf = ""
    for await (const chunk of process.stdin) buf += chunk
    files = buf.split("\n").filter(Boolean)
  }
  const record = decide(files)
  console.error(`${files.length} changed`)
  for (const [job, v] of Object.entries(record))
    console.log(v.run ? `RUN  ${job.padEnd(26)} ${v.via.join(" -> ")}  (${v.path})` : `--   ${job}`)
}
