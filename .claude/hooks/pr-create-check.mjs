#!/usr/bin/env node
// PreToolUse hook on Bash. .github/scripts/pr-create-check.mjs decides.
import { readFileSync } from "node:fs"
import { prCreateCheck } from "../../.github/scripts/pr-create-check.mjs"

const output = prCreateCheck(JSON.parse(readFileSync(0, "utf8")))
if (output) process.stdout.write(JSON.stringify(output))
