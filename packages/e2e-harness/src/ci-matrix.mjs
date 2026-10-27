#!/usr/bin/env node
import { appendFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { suites, validateSuites } from "./suites.mjs"

const shardSuites = {
  ordinary: (s) => s.phase === "ordinary",
  expiry: (s) => s.phase === "expiry",
  canary: (s) => s.phase === "ordinary" && s.canary,
  migration: (s) => s.phase === "isolated",
}

/**
 * The web-wallet-e2e matrix: clock-safe groups get independent stacks; migration replaces them.
 * A shard whose suites are all disabled gets no job, so it allocates no runner.
 */
export function ciMatrix(mode = "shared", entries = suites) {
  if (!["canary", "shared"].includes(mode)) throw new Error(`Unknown E2E mode: ${mode}`)
  validateSuites(entries)
  const groups =
    mode === "shared"
      ? [
          { name: "ordinary", mode: "ordinary", specs: "" },
          { name: "expiry", mode: "expiry", specs: "" },
        ]
      : [{ name: "canary", mode: "canary", specs: "" }]
  return [
    ...groups,
    {
      name: "migration",
      mode: "",
      specs: entries
        .filter((suite) => shardSuites.migration(suite) && !suite.disabled)
        .map((suite) => suite.path)
        .join(" "),
    },
  ].filter((shard) => {
    const selected = entries.filter(shardSuites[shard.name])
    return !selected.length || selected.some((suite) => !suite.disabled)
  })
}

export function disabledSummary(entries = suites) {
  const disabled = entries.filter((suite) => suite.disabled)
  if (!disabled.length) return ""
  return [
    "### Disabled E2E suites",
    "",
    "| Suite | Reason |",
    "| --- | --- |",
    ...disabled.map((suite) => `| ${suite.id} | ${suite.disabled} |`),
    "",
  ].join("\n")
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(ciMatrix(process.argv[2] ?? "shared")))
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, disabledSummary())
}
