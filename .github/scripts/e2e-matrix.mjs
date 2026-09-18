#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { suites, validateSuites } from "../../scripts/e2e/suites.mjs"

/**
 * The web-wallet-e2e matrix: one entry runs every compatible suite against a single shared stack,
 * the other keeps migration on a stack of its own because it replaces deployments.
 */
export function ciMatrix(mode = "shared") {
  if (!["canary", "shared"].includes(mode)) throw new Error(`Unknown E2E mode: ${mode}`)
  validateSuites()
  return [
    { name: "shared", shared: mode, specs: "" },
    {
      name: "migration",
      shared: "",
      specs: suites
        .filter((suite) => suite.phase === "isolated")
        .map((suite) => suite.path)
        .join(" "),
    },
  ]
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(ciMatrix(process.argv[2] ?? "shared")))
