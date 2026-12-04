import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const hook = fileURLToPath(new URL("../.claude/hooks/skill-notice.mjs", import.meta.url))

test("the hook names each skill it sees and never blocks one", () => {
  for (const skill of ["create-pr", "figma:figma-use", "other:review"]) {
    const input = JSON.stringify({ tool_name: "Skill", tool_input: { skill } })
    const { status, stdout } = spawnSync(process.execPath, [hook], { input, encoding: "utf8" })
    assert.equal(status, 0)
    assert.deepEqual(JSON.parse(stdout), { systemMessage: `Running the ${skill} skill` })
  }
})
