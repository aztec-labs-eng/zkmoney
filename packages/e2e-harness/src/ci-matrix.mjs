#!/usr/bin/env node
import { readFileSync, appendFileSync } from "node:fs"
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

/**
 * The web-wallet-e2e matrix: clock-safe groups get independent stacks; migration replaces them.
 * `smoke` runs the canaries plus every suite whose spec the plan changes, and falls back to the
 * complete inventory when `fullReason` names a cause.
 */
export function ciMatrix(mode = "shared", plan) {
  if (!["canary", "shared", "smoke"].includes(mode)) throw new Error(`Unknown E2E mode: ${mode}`)
  validateSuites()
  if (mode === "shared") return shared()
  if (mode === "canary")
    return [{ name: "canary", mode: "canary", specs: "", suites: "" }, migration()]
  if (fullReason(plan)) return shared()

  const changed = new Set(plan.changedFiles)
  const touched = suites.filter((suite) => changed.has(suiteFile(suite)))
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
export function describeMatrix(matrix, mode, plan) {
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
  const reason = mode === "smoke" ? fullReason(plan) : null
  const tier =
    mode !== "smoke"
      ? `\`${mode}\` mode`
      : reason
      ? `full inventory, because of ${reason}`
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
  const planIndex = rest.indexOf("--plan")
  const summaryIndex = rest.indexOf("--summary")
  // An unreadable plan leaves `plan` undefined, which `fullReason` turns into the full inventory.
  let plan
  try {
    if (planIndex >= 0) plan = JSON.parse(readFileSync(rest[planIndex + 1], "utf8"))
  } catch {}
  // `full-reason` prints why a pull request needs the full tier, or nothing.
  if (mode === "full-reason") {
    console.log(fullReason(plan) ?? "")
    process.exit(0)
  }
  const matrix = ciMatrix(mode, plan)
  if (summaryIndex >= 0) appendFileSync(rest[summaryIndex + 1], describeMatrix(matrix, mode, plan))
  console.log(JSON.stringify(matrix))
}
