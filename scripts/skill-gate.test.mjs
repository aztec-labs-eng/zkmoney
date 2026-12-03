import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const hook = fileURLToPath(new URL("../.claude/hooks/skill-gate.mjs", import.meta.url))

const run = (skill) => {
  const input = JSON.stringify({ tool_name: "Skill", tool_input: { skill } })
  return spawnSync(process.execPath, [hook], { input, encoding: "utf8" })
}

test("the hook runs a skill without a namespace and an allowlisted plugin's skill, with a notice", () => {
  for (const skill of [
    "create-pr",
    "figma:figma-use",
    "github:pr",
    "frontend-design:frontend-design",
  ]) {
    const { status, stdout } = run(skill)
    assert.equal(status, 0)
    assert.deepEqual(JSON.parse(stdout), { systemMessage: `Running the ${skill} skill` })
  }
})

test("the hook denies any other plugin's skill and points to the repo's skills", () => {
  for (const skill of ["other:create-pr", "figmax:use", "github-extra:pr"]) {
    const { status, stdout } = run(skill)
    assert.equal(status, 0)
    assert.deepEqual(JSON.parse(stdout), {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "This repo uses the skills in .claude/skills.",
      },
    })
  }
})
