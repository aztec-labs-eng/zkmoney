import { existsSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { loadPatterns } from "./patterns.mjs"
import { attemptsOf, patternsFile, unitDir } from "./unit.mjs"

export const SCHEMA = "obsidion.flake-report"
export const VERSION = 1

/** A test's disposition from its unit's attempts. See the package README for the contract. */
function unitTests(unit, attempts, tolerated) {
  const [first, second] = attempts
  if (!first || first.exitCode === 0) return []
  const tests = new Map()
  // An attempt's status for one test. "(file)", "(run)" and "(unit)" name no test case, so the
  // attempt's exit code decides them.
  const outcome = (result, failure) => {
    const failed = result.failures.find((other) => other.id === failure.id)
    const passed = /^\(.*\)$/.test(failure.name)
      ? result.exitCode === 0
      : result.passed.includes(failure.id)
    return {
      attempt: result.attempt,
      status: failed ? "failed" : passed ? "passed" : "not-run",
      excerpt: failed?.evidence ?? "",
      log: result.log,
    }
  }
  const disposition = (failure, outcomes) => {
    if (tolerated) return "tolerated"
    if (!failure.pattern) return "unmatched"
    const statuses = outcomes.map((attempt) => attempt.status)
    return statuses.join() === "failed,passed" ? "flaked" : "failed"
  }

  const failed = [...first.failures, ...(second?.failures ?? [])]
  for (const failure of failed) {
    if (tests.has(failure.id)) continue
    const outcomes = [first, second].filter(Boolean).map((result) => outcome(result, failure))
    tests.set(failure.id, {
      id: failure.id,
      suite: unit,
      file: failure.file,
      name: failure.name,
      disposition: disposition(failure, outcomes),
      pattern: failure.pattern ?? null,
      attempts: outcomes,
    })
  }
  return [...tests.values()]
}

function unitStatus(attempts, tolerated) {
  const last = attempts.at(-1)
  if (!last) return "missing"
  if (last.exitCode !== 0) return tolerated ? "tolerated" : "failed"
  return attempts.length > 1 ? "flaked" : "passed"
}

export function runInfo(env) {
  const runUrl =
    env.GITHUB_RUN_ID &&
    `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
  return {
    repository: env.GITHUB_REPOSITORY ?? null,
    workflow: env.GITHUB_WORKFLOW ?? null,
    job: env.GITHUB_JOB ?? null,
    runId: env.GITHUB_RUN_ID ? Number(env.GITHUB_RUN_ID) : null,
    runAttempt: env.GITHUB_RUN_ATTEMPT ? Number(env.GITHUB_RUN_ATTEMPT) : null,
    event: env.GITHUB_EVENT_NAME ?? null,
    ref: env.GITHUB_REF ?? null,
    headRef: env.GITHUB_HEAD_REF || null,
    sha: env.GITHUB_SHA ?? null,
    url: runUrl || null,
  }
}

/** The flake report for every unit recorded under the flake directory. */
export function buildReport(dir, { env = process.env, artifact = null } = {}) {
  const units = existsSync(resolve(dir, "units")) ? readdirSync(resolve(dir, "units")).sort() : []
  const report = {
    schema: SCHEMA,
    version: VERSION,
    generated: new Date().toISOString(),
    run: runInfo(env),
    artifact,
    // Every quarantine entry, so a consumer can act on an entry whose test passed.
    quarantine: loadPatterns(patternsFile(env)),
    units: [],
    tests: [],
  }
  for (const unit of units) {
    const attempts = attemptsOf(dir, unit)
    const toleratedFile = resolve(unitDir(dir, unit), "tolerated.json")
    const tolerated = existsSync(toleratedFile)
      ? JSON.parse(readFileSync(toleratedFile, "utf8"))
      : null
    report.units.push({
      unit,
      runner: attempts[0]?.runner ?? null,
      status: unitStatus(attempts, tolerated),
      attempts: attempts.length,
      ...(tolerated ? { tolerated: tolerated.reason } : {}),
    })
    report.tests.push(...unitTests(unit, attempts, tolerated))
  }
  return report
}

export function summarize(report) {
  const counts = {}
  for (const test of report.tests) counts[test.disposition] = (counts[test.disposition] ?? 0) + 1
  const lines = report.tests.map(
    (test) =>
      `| ${test.disposition} | \`${test.id.replace(/\|/g, "\\|")}\` | ${
        test.pattern?.github?.join(", ") ?? ""
      } |`,
  )
  const head = `Flake report: ${report.units.length} units, ${
    Object.entries(counts)
      .map(([disposition, count]) => `${count} ${disposition}`)
      .join(", ") || "no failed tests"
  }.`
  return lines.length
    ? `${head}\n\n| Disposition | Test | Owners |\n| --- | --- | --- |\n${lines.join("\n")}\n`
    : `${head}\n`
}
