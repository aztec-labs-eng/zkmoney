#!/usr/bin/env node
import { appendFileSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { suites, validateSuites } from "./suites.mjs"

const specRoots = { playwright: "packages/web-wallet/e2e/", vitest: "packages/sdk/" }
const suiteFile = (suite) => `${specRoots[suite.runner]}${suite.path}`

const migration = () => ({
  name: "migration",
  mode: "",
  specs: suites
    .filter((suite) => suite.phase === "isolated")
    .map((suite) => suite.path)
    .join(" "),
  suites: "",
})
const shared = () => [
  { name: "ordinary", mode: "ordinary", specs: "", suites: "" },
  { name: "expiry", mode: "expiry", specs: "", suites: "" },
  migration(),
]

const isE2eInfrastructure = (path, scheduled) =>
  path.startsWith("packages/e2e-harness/") ||
  // Sandbox bring-up and the fixture coordinator, which owns the clock warps expiry suites use.
  path.startsWith("scripts/dev-env/") ||
  path.startsWith("packages/sdk/test/shared-stack/") ||
  // The SDK relayer suites import these helpers, through `index.ts` among others.
  path.startsWith("packages/sdk/test/utils/") ||
  path === "packages/web-wallet/playwright.config.ts" ||
  (path.startsWith("packages/web-wallet/e2e/") && !scheduled.has(path)) ||
  path === "vendor/oxide" ||
  path.startsWith("vendor/oxide/")

/** Why a pull request needs the complete inventory, or null when the smoke tier covers its diff. */
export function fullReason(plan) {
  if (plan?.version !== 6) return "the plan is missing or has an unknown version"
  if (plan.source.all) return "the plan could not establish the diff"
  if (plan.workspaceGlobalFiles.length > 0)
    return `workspace-global input ${plan.workspaceGlobalFiles[0]}`
  if (plan.outsideWorkspaceFiles.length > 0)
    return `input outside the package graph ${plan.outsideWorkspaceFiles[0]}`
  const scheduled = new Set(suites.map(suiteFile))
  const infrastructure = plan.changedFiles.find((path) => isE2eInfrastructure(path, scheduled))
  if (infrastructure) return `E2E infrastructure or Oxide pin ${infrastructure}`
  return null
}

export const NO_MAP = "no coverage map"

/** A suite entry older than this no longer describes the code it ran against. */
export const COVERAGE_MAX_AGE_DAYS = 14
/** A map whose last capture is older than this means the nightly recording stopped. */
export const MAP_MAX_AGE_DAYS = 7
/** A changed file that this share of the measured suites executed makes a near-full run. */
export const HOT_FILE_SHARE = 0.9

/**
 * Inputs that change what suites run on without executing in the browser, so coverage cannot see
 * them. `fullReason` already covers the harness, sandbox bring-up, Playwright config and Oxide pin.
 */
const coverageBlindInputs = [
  ["an env file", (path) => /(^|\/)\.env(\.[^/]*)?$/.test(path)],
  [
    "a Noir source or contract artifact",
    (path) =>
      path.endsWith(".nr") ||
      ["contracts/", "circuits/", "src/artifacts/"].some((dir) =>
        path.startsWith(`packages/contracts/${dir}`),
      ),
  ],
  ["the Vite config", (path) => path === "packages/web-wallet/vite.config.ts"],
  ["feature-flag defaults", (path) => path === "packages/web-wallet/src/config/features.ts"],
  ["sandbox bring-up", (path) => path.startsWith("packages/tooling/sandbox-env/")],
]

const isUnitTest = (path) => /\.test\.[cm]?[jt]sx?$/.test(path)
const DAY = 86_400_000

/** Each suite's result from the latest attempt. A rerun leaves every attempt's results. */
function latestResults(results) {
  const latest = new Map()
  for (const result of results)
    if ((latest.get(result.id)?.finished ?? -1) < (result.finished ?? 0))
      latest.set(result.id, result)
  return latest
}

/** The ids of the suites whose latest result failed. `tolerated` is a known flake that passes. */
const failedSuites = (results) =>
  [...latestResults(results).values()]
    .filter((r) => r.status === "failed")
    .map((r) => r.id)
    .sort()

const full = (reason) => ({ fullReason: reason, suites: [], hot: [] })

/**
 * The suites the measured coverage map selects for a plan (docs/ci-test-tiers.md#coverage-map), or
 * the reason the diff needs the complete inventory. A changed file the map has never seen executed
 * fails open, since the map cannot tell which suites it reaches. `previousResults` holds the suite
 * results of this pull request's previous run, and is empty when that run left none.
 */
export function coverageSelection(
  plan,
  map,
  now = Date.now(),
  { maxAgeDays = MAP_MAX_AGE_DAYS, previousResults } = {},
) {
  const reason = fullReason(plan)
  if (reason) return full(reason)
  for (const path of plan.changedFiles)
    for (const [rule, matches] of coverageBlindInputs)
      if (matches(path)) return full(`${rule} ${path}, which coverage cannot see`)
  if (map?.version !== 1) return full(NO_MAP)
  const age = (now - Date.parse(map.captured)) / DAY
  if (!(age <= maxAgeDays))
    return full(
      Number.isNaN(age)
        ? "a coverage map with no capture time"
        : `a coverage map last captured ${Math.floor(
            age,
          )} days ago, past the ${maxAgeDays}-day cutoff`,
    )

  const scheduled = suites.filter((suite) => suite.phase !== "preflight")
  const fresh = (entry) => entry && now - Date.parse(entry.captured) <= COVERAGE_MAX_AGE_DAYS * DAY
  const reaches = new Map()
  for (const [id, entry] of Object.entries(map.suites))
    if (fresh(entry))
      for (const file of entry.files) reaches.set(file, [...(reaches.get(file) ?? []), id])
  const measured = scheduled.filter(
    (suite) => suite.runner === "playwright" && fresh(map.suites[suite.id]),
  ).length

  // A Node suite and a suite with no fresh entry are unmeasured, so they keep their graph selection.
  const selected = new Set(
    scheduled
      .filter((suite) =>
        suite.runner === "playwright"
          ? !fresh(map.suites[suite.id])
          : plan.affectedPackages?.includes("@obsidion/sdk"),
      )
      .map((suite) => suite.id),
  )
  const specs = new Map(scheduled.map((suite) => [suiteFile(suite), suite.id]))
  // Repository-only inputs such as `.github/**` never widen suite selection.
  const ignored = new Set([...(plan.documentationFiles ?? []), ...(plan.repositoryFiles ?? [])])
  const hot = []
  for (const path of plan.changedFiles) {
    if (specs.has(path)) selected.add(specs.get(path))
    else if (ignored.has(path) || isUnitTest(path)) continue
    else if (!reaches.has(path)) return full(`${path} is not in the coverage map`)
    else {
      const reached = reaches.get(path)
      if (reached.length >= HOT_FILE_SHARE * measured) hot.push(path)
      for (const id of reached) selected.add(id)
    }
  }
  const ids = new Set(scheduled.map((suite) => suite.id))
  // null: the previous run left no results to read.
  const rerun =
    previousResults === undefined
      ? undefined
      : previousResults.length
      ? failedSuites(previousResults).filter((id) => ids.has(id))
      : null
  for (const id of rerun ?? []) selected.add(id)
  return {
    fullReason: null,
    suites: scheduled.filter((suite) => selected.has(suite.id)).map((suite) => suite.id),
    hot,
    ...(rerun === undefined ? {} : { rerun }),
  }
}

/** The coverage selection as Markdown for a job summary. */
export function describeCoverage(selection) {
  const total = suites.filter((suite) => suite.phase !== "preflight").length
  const share = `${HOT_FILE_SHARE * 100}%`
  return [
    "### Coverage selection",
    "",
    selection.fullReason
      ? `Would run the full inventory, because of ${selection.fullReason}.`
      : `Would run ${selection.suites.length} of ${total} suites, plus the canaries: ${
          selection.suites.join(", ") || "none"
        }.`,
    "",
    ...(selection.hot?.length
      ? [
          `Hot files, each executed by at least ${share} of the measured suites, make this a near-full run: ${selection.hot.join(
            ", ",
          )}.`,
          "",
        ]
      : []),
    ...(selection.rerun === null
      ? ["This pull request's previous run left no suite results, so no failed suite is added.", ""]
      : selection.rerun?.length
      ? [
          `Adds the suites that failed on this pull request's previous run: ${selection.rerun.join(
            ", ",
          )}.`,
          "",
        ]
      : []),
  ].join("\n")
}

/** Full runs with a failure and a measured selection that must show no miss before enforcement. */
export const MISS_RULE_RUNS = 20

/**
 * Compares a full run's suite results with the selection. A miss is a failed suite the selection
 * and the canaries leave out. A rerun leaves every attempt's results, so the latest one counts.
 */
export function coverageCheck(selection, results) {
  const latest = latestResults(results)
  const failed = failedSuites(results)
  // Selecting one expiry suite runs the whole ordered expiry group.
  const expiry = suites.some((s) => s.phase === "expiry" && selection.suites.includes(s.id))
  const ran = new Set(
    suites
      .filter(
        (s) => s.canary || selection.suites.includes(s.id) || (expiry && s.phase === "expiry"),
      )
      .map((s) => s.id),
  )
  // Migration runs outside the shared harness and writes no result.
  const missing = suites
    .filter((suite) => ["ordinary", "expiry"].includes(suite.phase) && !latest.has(suite.id))
    .map((suite) => suite.id)
  return {
    failed,
    misses: selection.fullReason ? [] : failed.filter((id) => !ran.has(id)),
    missing,
    // Only a run that could have missed a failure tests the selector.
    sample: !selection.fullReason && failed.length > 0 && missing.length === 0,
  }
}

export function describeCoverageCheck({ failed, misses, missing, sample }) {
  const total = suites.filter((suite) => ["ordinary", "expiry"].includes(suite.phase)).length
  return [
    "### Coverage selection misses",
    "",
    missing.length === total
      ? "No suite results were found, so this run measured nothing."
      : `Failed suites: ${failed.join(", ") || "none"}. Failed outside the selection: ${
          misses.join(", ") || "none"
        }.`,
    "",
    ...(missing.length && missing.length < total
      ? [`No result for ${missing.join(", ")}, so the comparison is incomplete.`, ""]
      : []),
    sample
      ? `This run counts toward the enforcement rule of no misses across ${MISS_RULE_RUNS} such runs (docs/ci-test-tiers.md#enforcement-rule).`
      : "This run does not count toward the enforcement rule: it needs a measured selection, complete results and a failure.",
    "",
  ].join("\n")
}

function resultFiles(dir) {
  try {
    return readdirSync(dir, { recursive: true })
      .filter((path) => path.endsWith("result.json"))
      .map((path) => JSON.parse(readFileSync(join(dir, path), "utf8")))
  } catch {
    return []
  }
}

// Without a map the PR tier keeps selecting by changed specs, which needs no measurement.
const usable = (selection) => selection && selection.fullReason !== NO_MAP

/** Why a pull request runs the complete web E2E inventory, or null when smoke covers it. */
export function smokeFullReason(plan, selection) {
  return fullReason(plan) ?? (usable(selection) ? selection.fullReason : null)
}

/**
 * The web-wallet-e2e matrix: clock-safe groups get independent stacks; migration replaces them.
 * `smoke` runs the canaries plus the coverage selection, or plus every suite whose spec the plan
 * changes when no map was read. It falls back to the complete inventory when `smokeFullReason`
 * names a cause.
 */
export function ciMatrix(mode = "shared", plan, selection) {
  if (!["canary", "shared", "smoke"].includes(mode)) throw new Error(`Unknown E2E mode: ${mode}`)
  validateSuites()
  if (mode === "shared") return shared()
  if (mode === "canary")
    return [{ name: "canary", mode: "canary", specs: "", suites: "" }, migration()]
  if (smokeFullReason(plan, selection)) return shared()

  const chosen = usable(selection) ? new Set(selection.suites) : null
  const changed = new Set(plan.changedFiles)
  const touched = suites.filter((suite) =>
    chosen ? chosen.has(suite.id) : changed.has(suiteFile(suite)),
  )
  const extra = touched.filter((suite) => suite.phase === "ordinary" && !suite.canary)
  return [
    { name: "smoke", mode: "canary", specs: "", suites: extra.map((suite) => suite.id).join(" ") },
    ...(touched.some((suite) => suite.phase === "expiry")
      ? [{ name: "expiry", mode: "expiry", specs: "", suites: "" }]
      : []),
    ...(touched.some((suite) => suite.phase === "isolated") ? [migration()] : []),
  ]
}

/** The suites a matrix runs and defers, as Markdown for a job summary. */
export function describeMatrix(matrix, mode, plan, selection) {
  const run = new Set()
  for (const job of matrix) {
    for (const suite of suites) {
      const selected =
        (job.mode === "canary" &&
          suite.phase === "ordinary" &&
          (suite.canary || job.suites.split(" ").includes(suite.id))) ||
        (job.mode === "ordinary" && suite.phase === "ordinary") ||
        (job.mode === "expiry" && suite.phase === "expiry") ||
        (job.mode === "" && suite.phase === "isolated")
      if (selected) run.add(suite.id)
    }
  }
  const scheduled = suites.filter((suite) => suite.phase !== "preflight")
  const deferred = scheduled.filter((suite) => !run.has(suite.id)).map((suite) => suite.id)
  const reason = mode === "smoke" ? smokeFullReason(plan, selection) : null
  const tier =
    mode !== "smoke"
      ? `\`${mode}\` mode`
      : reason
      ? `full inventory, because of ${reason}`
      : usable(selection)
      ? "smoke: canaries plus the suites the coverage map selects"
      : "smoke: canaries plus changed suites"
  return [
    `### Web E2E: ${tier}`,
    "",
    `Runs ${run.size} of ${scheduled.length} suites: ${[...run].join(", ")}.`,
    "",
    deferred.length
      ? `Deferred to the full tier (docs/ci-test-tiers.md): ${deferred.join(", ")}.`
      : "Nothing is deferred.",
    "",
  ].join("\n")
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode = "shared", ...rest] = process.argv.slice(2)
  const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined)
  const readJson = (path) => {
    try {
      return path ? JSON.parse(readFileSync(path, "utf8")) : undefined
    } catch {}
  }
  const summaryIndex = rest.indexOf("--summary")
  // An unreadable plan leaves `plan` undefined, which `fullReason` turns into the full inventory.
  const plan = readJson(option("--plan"))
  // `full-reason` prints why a pull request needs the full tier, or nothing.
  if (mode === "full-reason") {
    console.log(fullReason(plan) ?? "")
    process.exit(0)
  }
  // `coverage` prints the coverage selection as JSON. An unreadable map selects the full inventory.
  // `--previous-results` names this pull request's previous run's results; an empty one means none.
  if (mode === "coverage") {
    const previous = option("--previous-results")
    const maxAgeDays = Number(process.env.COVERAGE_MAP_MAX_AGE_DAYS) || MAP_MAX_AGE_DAYS
    const previousResults = previous === undefined ? undefined : resultFiles(previous)
    const selection = coverageSelection(plan, readJson(option("--map")), Date.now(), {
      maxAgeDays,
      previousResults,
    })
    console.log(JSON.stringify(selection))
    process.exit(0)
  }
  // `coverage-check` writes the miss report to the summary and prints a warning for each miss.
  if (mode === "coverage-check") {
    const selection = readJson(option("--selection"))
    if (!selection) process.exit(0)
    const check = coverageCheck(selection, resultFiles(option("--results")))
    if (summaryIndex >= 0) appendFileSync(rest[summaryIndex + 1], describeCoverageCheck(check))
    if (check.sample)
      console.log(
        `::notice title=Coverage selection sample::${check.failed.length} failed, ${check.misses.length} missed`,
      )
    for (const id of check.misses)
      console.log(
        `::warning title=Coverage selection miss::${id} failed, and the coverage selection would have skipped it`,
      )
    process.exit(0)
  }
  const selection = readJson(option("--coverage"))
  const matrix = ciMatrix(mode, plan, selection)
  if (summaryIndex >= 0)
    appendFileSync(
      rest[summaryIndex + 1],
      describeMatrix(matrix, mode, plan, selection) +
        (selection ? describeCoverage(selection) : ""),
    )
  console.log(JSON.stringify(matrix))
}
