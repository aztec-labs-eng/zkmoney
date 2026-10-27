import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

const workflow = readFileSync(new URL("../workflows/ci-sandbox.yml", import.meta.url), "utf8")
const jobs = new Map(
  workflow
    .split("\njobs:\n")[1]
    .split(/(?=^  [\w-]+:\n)/m)
    .filter(Boolean)
    .map((block) => [block.match(/^  ([\w-]+):/)[1], block.match(/^    if: (.+)$/m)?.[1]]),
)
const gates = {
  "sdk-tests": "run_sdk",
  "fpc-helpers": "run_fpc",
  "metadata-migration": "run_front_core",
  "front-core-anvil": "run_front_core",
  "e2e-suites": "run_e2e",
  "web-wallet-e2e": "run_e2e",
}
const flags = [...new Set(Object.values(gates))]

for (const event of ["workflow_dispatch", "pull_request", "push"]) {
  test(`${event} honors every combination of the caller's sandbox selections`, () => {
    for (let mask = 0; mask < 1 << flags.length; mask++) {
      const inputs = Object.fromEntries(flags.map((flag, index) => [flag, Boolean(mask & (1 << index))]))
      for (const [job, flag] of Object.entries(gates)) {
        const condition = jobs.get(job)
        assert.ok(condition, `${job} must have a suite gate`)
        assert.equal(
          runInNewContext(condition, { github: { event_name: event }, inputs }),
          inputs[flag],
          `${job} must honor ${flag}=${inputs[flag]} on ${event}`,
        )
      }
    }
  })
}

for (const trigger of ["workflow_dispatch", "workflow_call"]) {
  test(`${trigger} defaults to all sandbox suites`, () => {
    const block = workflow.split(`  ${trigger}:\n`)[1].split(/^  \w/m)[0]
    for (const flag of flags) {
      const input = block.match(new RegExp(`^      ${flag}:\\n((?: {8}.+\\n)*)`, "m"))?.[1]
      assert.match(input ?? "", /^        type: boolean$/m, `${flag} must be a boolean input`)
      assert.match(input, /^        default: true$/m, `${flag} must default on`)
    }
  })
}
