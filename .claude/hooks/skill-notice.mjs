#!/usr/bin/env node
// PreToolUse hook on Skill: shows the user which skill runs, so a skill the agent starts on its own
// is visible. Tests: `node --test scripts/skill-notice.test.mjs`.
import { readFileSync } from "node:fs"

const skill = String(JSON.parse(readFileSync(0, "utf8"))?.tool_input?.skill ?? "")
process.stdout.write(JSON.stringify({ systemMessage: `Running the ${skill} skill` }))
