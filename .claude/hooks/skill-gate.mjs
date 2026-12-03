#!/usr/bin/env node
// PreToolUse hook on Skill. scripts/skill-gate.mjs decides.
import { readFileSync } from "node:fs"
import { skillGate } from "../../scripts/skill-gate.mjs"

process.stdout.write(JSON.stringify(skillGate(JSON.parse(readFileSync(0, "utf8")))))
