#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { suites, validateSuites } from "./suites.mjs"

/** The web-wallet-e2e matrix: clock-safe groups get independent stacks; migration replaces them. */
export function ciMatrix(mode = "shared") {
  if (!["canary", "shared"].includes(mode)) throw new Error(`Unknown E2E mode: ${mode}`)
  validateSuites()
  // The expiry phase's only suite, payments-paylink, is skipped, so CI starts no expiry stack.
  const groups =
    mode === "shared"
      ? [{ name: "ordinary", mode: "ordinary", specs: "" }]
      : [{ name: "canary", mode: "canary", specs: "" }]
  return [
    ...groups,
    {
      name: "migration",
      mode: "",
      specs: suites
        .filter((suite) => suite.phase === "isolated")
        .map((suite) => suite.path)
        .join(" "),
    },
  ]
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(ciMatrix(process.argv[2] ?? "shared")))
