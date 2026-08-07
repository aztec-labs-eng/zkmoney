#!/usr/bin/env node
/**
 * ci-infra.yml writes one job per terraform root instead of a matrix, so nothing but this stops
 * a copy-pasted job from checking the wrong root. Asserts, for every check- and plan- job, that
 * the job id, its `if:` flag, its display name and the root path it passes to the script all
 * name the same root — and that the roots covered match detect-domains' IAC_ROOTS exactly.
 *
 * Usage: node .github/scripts/iac-jobs-check.mjs
 */

import { readFileSync } from "node:fs"
import { IAC_ROOTS } from "./detect-domains.mjs"

const yml = readFileSync(".github/workflows/ci-infra.yml", "utf8")

/** "iac/envs/staging/core" -> { id: "staging-core", flag: "staging_core", name: "Staging Core" } */
const forms = (root) => {
  const parts = root.split("/").slice(2)
  return {
    id: parts.join("-"),
    flag: parts.join("_"),
    name: parts.map((p) => p[0].toUpperCase() + p.slice(1)).join(" "),
  }
}

const jobs = [...yml.matchAll(/^ {2}(check|plan)-([a-z-]+):\n((?: {4}.*\n|\n)*)/gm)].map(
  ([, kind, id, body]) => ({ kind, id, body }),
)

const errors = []
const seen = { check: new Set(), plan: new Set() }

for (const { kind, id, body } of jobs) {
  const root = IAC_ROOTS.find((r) => forms(r).id === id)
  if (!root) {
    errors.push(`${kind}-${id}: job id matches no root in IAC_ROOTS`)
    continue
  }
  seen[kind].add(root)
  const { flag, name } = forms(root)

  if (!body.includes(`if: inputs.${flag}\n`))
    errors.push(`${kind}-${id}: expected \`if: inputs.${flag}\``)
  if (!body.includes(`name: ${kind === "check" ? "Check" : "Plan"} — ${name}\n`))
    errors.push(`${kind}-${id}: display name should end "— ${name}"`)

  const passed = [...body.matchAll(/tf-(?:check|plan)\.sh (\S+)/g)].map((m) => m[1])
  if (passed.length !== 1) errors.push(`${kind}-${id}: expected exactly one tf-*.sh call`)
  else if (passed[0] !== root)
    errors.push(`${kind}-${id}: passes ${passed[0]}, should pass ${root}`)
}

// Every root is checked; only the roots ci.yml's table marks plannable are planned.
const missing = IAC_ROOTS.filter((r) => !seen.check.has(r))
if (missing.length) errors.push(`no check job for: ${missing.join(", ")}`)

const PLANNED = IAC_ROOTS.filter((r) => r.startsWith("iac/envs/staging/"))
const planDiff = [
  ...PLANNED.filter((r) => !seen.plan.has(r)).map((r) => `missing plan job for ${r}`),
  ...[...seen.plan].filter((r) => !PLANNED.includes(r)).map((r) => `${r} must not plan on a PR`),
]
errors.push(...planDiff)

if (errors.length) {
  console.error("ci-infra.yml is inconsistent:")
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}
console.log(`ci-infra.yml consistent: ${seen.check.size} check jobs, ${seen.plan.size} plan jobs`)
