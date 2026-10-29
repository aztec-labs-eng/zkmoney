#!/usr/bin/env node
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { buildReport, summarize } from "./report.mjs"
import { attempt, flakeDir, runUnit } from "./unit.mjs"

const usage = `Usage:
  cli.mjs run --unit <name> --runner <vitest|playwright|plain> --timeout <seconds> -- <command...>
  cli.mjs report --out <file> [--artifact <name>]`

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
    if (command.length === 0) throw new Error(usage)
    const unit = { unit: options.unit, runner: options.runner, args: command }
    return subcommand === "run"
      ? runUnit({ ...unit, timeout: Number(options.timeout) })
      : attempt(unit)
  }
  if (subcommand === "report") {
    if (!options.out) throw new Error(usage)
    const report = buildReport(flakeDir(), { artifact: options.artifact ?? null })
    mkdirSync(dirname(resolve(options.out)), { recursive: true })
    writeFileSync(options.out, JSON.stringify(report, null, 2))
    const summary = summarize(report)
    console.log(summary)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
    return 0
  }
  throw new Error(usage)
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
