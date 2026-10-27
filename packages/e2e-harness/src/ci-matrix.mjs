#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { suites, validateSuites } from "./suites.mjs"

/**
 * The web-wallet-e2e matrix: clock-safe groups get independent stacks; isolated (migration) specs,
 * which replace deployments, get one more when any exist.
 */
export function ciMatrix(mode = "shared") {
  if (!["canary", "shared"].includes(mode)) throw new Error(`Unknown E2E mode: ${mode}`)
  validateSuites()
  const groups =
    mode === "shared"
      ? [
          { name: "ordinary", mode: "ordinary", specs: "" },
          { name: "expiry", mode: "expiry", specs: "" },
        ]
      : [{ name: "canary", mode: "canary", specs: "" }]
  const isolated = suites.filter((suite) => suite.phase === "isolated").map((suite) => suite.path)
  return isolated.length
    ? [...groups, { name: "migration", mode: "", specs: isolated.join(" ") }]
    : groups
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(ciMatrix(process.argv[2] ?? "shared")))
