#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const packageDir = fileURLToPath(new URL("../../packages/tooling/kms-ops/", import.meta.url))
const result = spawnSync(
  "pnpm",
  ["--silent", "--dir", packageDir, "send:sepolia", ...process.argv.slice(2)],
  { stdio: "inherit" },
)
if (result.error) console.error(result.error.message)
process.exit(result.status ?? 1)
