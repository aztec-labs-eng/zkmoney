// The PreToolUse decision for a Skill call (.claude/hooks/skill-gate.mjs): a skill without a
// plugin namespace runs, and so does a skill of an allowlisted plugin. Tests: `node --test
// scripts/skill-gate.test.mjs`.

const PLUGINS = new Set(["figma", "github", "frontend-design"])

const DENY = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: "This repo uses the skills in .claude/skills.",
  },
}

/** The hook's output for a Skill call's input, or undefined to allow it. */
export function skillGate(input) {
  const skill = String(input?.tool_input?.skill ?? "")
  const at = skill.indexOf(":")
  if (at < 0 || PLUGINS.has(skill.slice(0, at))) return undefined
  return DENY
}
