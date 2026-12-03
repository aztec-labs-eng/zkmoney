#!/usr/bin/env node
// PreToolUse hook on Skill. scripts/skill-gate.mjs decides.
import { readFileSync } from "node:fs"
import { skillGate } from "../../scripts/skill-gate.mjs"

const output = skillGate(JSON.parse(readFileSync(0, "utf8")))
if (output) process.stdout.write(JSON.stringify(output))
