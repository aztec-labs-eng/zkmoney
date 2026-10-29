#!/usr/bin/env node
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { dirname, resolve } from "node:path"
import { loadCodeowners } from "./codeowners.mjs"
import { githubClient } from "./github.mjs"
import { ROOT, SCHEMA, VERSION } from "./constants.mjs"
import { quarantineErrors } from "./quarantine.mjs"
import { applyTriage, flakyOccurrences, planTriage } from "./triage.mjs"

// Triage runs on a bare runner without the workspace install, so modules that need js-yaml load
// only for the subcommands that use them.
const withPatterns = async () => ({
  ...(await import("./patterns.mjs")),
  ...(await import("./report.mjs")),
  ...(await import("./unit.mjs")),
})

const usage = `Usage:
  cli.mjs run --unit <name> --runner <vitest|playwright|plain> --timeout <seconds> -- <command...>
  cli.mjs report --out <file> [--artifact <name>]
  cli.mjs triage --reports <dir> --attempt <run attempt> [--dry-run true] [--deflake-ref <branch>]
  cli.mjs check-quarantine [--today <YYYY-MM-DD>]`

/** The flake report at the root of each downloaded artifact; runner reports sit deeper. */
function readReports(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => resolve(dir, entry.name, "report.json"))
    .filter(existsSync)
    .flatMap((path) => {
      try {
        const report = JSON.parse(readFileSync(path, "utf8"))
        if (report.schema === SCHEMA && report.version === VERSION) return [report]
        console.warn(`Skipping ${path}: schema ${report.schema} version ${report.version}`)
      } catch (error) {
        console.warn(`Skipping ${path}: ${error.message}`)
      }
      return []
    })
}

async function triage(options) {
  const reports = readReports(options.reports)
  const codeowners = loadCodeowners(ROOT)
  const attempt = Number(options.attempt)
  if (options["dry-run"] === "true") {
    const plan = planTriage(flakyOccurrences(reports, attempt), [], codeowners)
    console.log(JSON.stringify(plan, null, 2))
    return 0
  }
  const github = githubClient({
    repository: process.env.GITHUB_REPOSITORY,
    token: process.env.GITHUB_TOKEN,
  })
  await applyTriage({ reports, attempt, github, codeowners, deflakeRef: options["deflake-ref"] })
  return 0
}

function parse(argv) {
  const split = argv.indexOf("--")
  const flags = split >= 0 ? argv.slice(0, split) : argv
  const options = {}
  for (let index = 0; index < flags.length; index += 2) {
    if (!flags[index].startsWith("--") || flags[index + 1] === undefined) throw new Error(usage)
    options[flags[index].slice(2)] = flags[index + 1]
  }
  return { options, command: split >= 0 ? argv.slice(split + 1) : [] }
}

async function main([subcommand, ...rest]) {
  const { options, command } = parse(rest)
  if (subcommand === "run" || subcommand === "attempt") {
    const { attempt, runUnit } = await withPatterns()
    if (command.length === 0) throw new Error(usage)
    const unit = { unit: options.unit, runner: options.runner, args: command }
    return subcommand === "run"
      ? runUnit({ ...unit, timeout: Number(options.timeout) })
      : attempt(unit)
  }
  if (subcommand === "report") {
    const { buildReport, flakeDir, summarize } = await withPatterns()
    if (!options.out) throw new Error(usage)
    const report = buildReport(flakeDir(), { artifact: options.artifact ?? null })
    mkdirSync(dirname(resolve(options.out)), { recursive: true })
    writeFileSync(options.out, JSON.stringify(report, null, 2))
    const summary = summarize(report)
    console.log(summary)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
    return 0
  }
  if (subcommand === "triage") {
    if (!options.reports || !options.attempt) throw new Error(usage)
    return triage(options)
  }
  if (subcommand === "check-quarantine") {
    const { loadPatterns, patternsFile } = await withPatterns()
    const today = options.today ?? new Date().toISOString().slice(0, 10)
    const errors = quarantineErrors(loadPatterns(patternsFile()), today)
    for (const error of errors) console.error(`.test_patterns.yml ${error}`)
    if (errors.length === 0) console.log(`Quarantine entries are valid on ${today}.`)
    return errors.length ? 1 : 0
  }
  throw new Error(usage)
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
