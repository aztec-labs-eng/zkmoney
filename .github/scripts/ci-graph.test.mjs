#!/usr/bin/env node --test
/**
 * Invariants for the CI graph, plus a few worked examples.
 *
 * The invariants are what make the routing safe: they assert properties that must hold for any
 * graph, so they keep holding as the repo changes. The examples below them assert today's
 * answers and will need editing when routing deliberately moves — they are documentation of
 * intent, not the safety net.
 *
 *   node --test .github/scripts/ci-graph.test.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"

import { ALIASES, DECLARED_UNITS, JOBS } from "./ci-graph.mjs"
import { CI_UNITS, WORKSPACE_UNITS } from "./ci-graph.generated.mjs"
import { UNRESOLVED, classify, danglingDeps, decide, outputKey } from "./ci-resolve.mjs"

const ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()
const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8", maxBuffer: 5e7 })
  .split("\n")
  .filter(Boolean)

const jobIds = Object.keys(JOBS)
const running = (...files) =>
  Object.entries(decide(files))
    .filter(([, v]) => v.run)
    .map(([j]) => j)
    .sort()

// ── Invariants ──────────────────────────────────────────────────────────────────────────────

test("every tracked file belongs to a unit", () => {
  const orphans = tracked.filter((f) => classify(f) === UNRESOLVED)
  assert.deepEqual(
    orphans.slice(0, 20),
    [],
    `${orphans.length} paths belong to no unit, so nothing routes them. Give them a DECLARED_UNITS entry.`,
  )
})

test("no dep names a unit that does not exist", () => assert.deepEqual(danglingDeps(), []))

test("the generated half is not stale", () => {
  execFileSync("node", [".github/scripts/ci-graph-gen.mjs", "--check"], { cwd: ROOT })
})

test("every job is wired into ci.yml", () => {
  const yml = readFileSync(`${ROOT}/.github/workflows/ci.yml`, "utf8")
  const unwired = [...jobIds.map(outputKey), ...Object.keys(ALIASES)].filter(
    (k) => !yml.includes(`steps.plan.outputs.${k}`),
  )
  assert.deepEqual(unwired, [], "declared but never exposed as a detect output")
})

test("every alias names a real job", () => {
  const bad = Object.entries(ALIASES).flatMap(([f, js]) =>
    js.filter((j) => !JOBS[j]).map((j) => `${f} -> ${j}`),
  )
  assert.deepEqual(bad, [])
})

test("every declared unit reaches at least one job", () => {
  const ids = Object.keys(DECLARED_UNITS)
  const reached = new Set(
    ids.filter((id) => {
      const probe = (DECLARED_UNITS[id].paths ?? [`${id}/`])[0]
        .replace(/\*/, "x")
        .replace(/\/$/, "/probe")
      return running(probe).length > 0
    }),
  )
  // Declared precisely so they reach nothing: they exist to own paths, not to book work.
  const expectedDead = ["docs", "repo/attic", "repo/tooling", "iac"]
  const dead = ids.filter((id) => !reached.has(id) && !expectedDead.includes(id))
  assert.deepEqual(dead, [], "units nothing can ever be booked by — dead weight")
})

test("a job's own workflow books it, and no other suite", () => {
  for (const [job, spec] of Object.entries(JOBS)) {
    if (!spec.workflow) continue
    const booked = running(spec.workflow)
    assert.ok(booked.includes(job), `${spec.workflow} does not book ${job}`)
    const others = booked.filter((j) => j !== "ci/checks" && JOBS[j].workflow !== spec.workflow)
    assert.deepEqual(others, [], `${spec.workflow} also books unrelated suites`)
  }
})

test("an unreadable or oversized diff runs everything", () => {
  assert.deepEqual(running(UNRESOLVED), jobIds.sort())
  const huge = Array.from({ length: 400 }, (_, i) => `packages/core/src/f${i}.ts`)
  assert.deepEqual(running(...huge), jobIds.sort())
})

test("a mixed change is the union, with no mode switch", () => {
  const a = running("packages/design-system/src/x.tsx")
  const b = running("packages/backend/src/fpc/FPCManager.ts")
  assert.deepEqual(
    running("packages/design-system/src/x.tsx", "packages/backend/src/fpc/FPCManager.ts"),
    [...new Set([...a, ...b])].sort(),
  )
})

test("every run carries a witness", () => {
  for (const [job, v] of Object.entries(decide(["packages/sdk/src/index.ts"]))) {
    if (!v.run) continue
    assert.ok(v.path, `${job} runs with no booking path`)
    assert.ok(v.via?.length, `${job} runs with no dep chain`)
  }
})

// ── Reconciliation ──────────────────────────────────────────────────────────────────────────

const reconcile = (files, reported) => {
  const env = { ...process.env, RECORD: JSON.stringify(decide(files)), REPORTED: reported }
  try {
    execFileSync("node", [".github/scripts/ci-reconcile.mjs"], { cwd: ROOT, env, stdio: "pipe" })
    return 0
  } catch (e) {
    return e.status
  }
}

test("a booked job that reported passes reconciliation", () =>
  assert.equal(reconcile(["packages/design-system/src/x.tsx"], "sandbox-tests success"), 0))

test("a booked job that silently skipped fails it", () =>
  assert.equal(reconcile(["packages/design-system/src/x.tsx"], "sandbox-tests skipped"), 1))

test("a booked job that never reported at all fails it", () =>
  assert.equal(reconcile(["packages/design-system/src/x.tsx"], "unit-tests success"), 1))

test("every job the graph can book maps to a ci.yml job", () => {
  // Reconciliation is only sound if no booked job is unreportable, so prove it for all of them.
  assert.equal(reconcile([UNRESOLVED], ""), 1)
  const env = { ...process.env, RECORD: JSON.stringify(decide([UNRESOLVED])), REPORTED: "" }
  let out = ""
  try {
    execFileSync("node", [".github/scripts/ci-reconcile.mjs"], { cwd: ROOT, env, stdio: "pipe" })
  } catch (e) {
    out = e.stdout.toString()
  }
  assert.ok(!out.includes("no ci.yml job reports it"), out)
})

// ── Worked examples ─────────────────────────────────────────────────────────────────────────

const CASES = [
  ["docs anywhere", ["README.md", "docs/mobile/setup.md", "packages/web-wallet/README.md"], []],
  ["docs vault, non-md", ["docs/.obsidian/app.json"], []],
  ["terraform", ["iac/envs/prod/core/dnssec.tf"], []],
  [
    "design-system reaches the web wallet through its vitest alias",
    ["packages/design-system/src/components/Button.tsx"],
    ["sandbox/build-contracts", "sandbox/web-wallet", "sandbox/web-wallet-e2e"],
  ],
  [
    "a backend service is not the backend package",
    ["packages/backend/account-service/src/index.ts"],
    ["postgres/account-service", "sandbox/build-contracts", "sandbox/web-wallet-e2e"],
  ],
  [
    "a JSI fork reaches the mobile vitest suite",
    ["packages/mobile/aztec/bb-rn.js/src/index.ts"],
    ["bbrn/parity", "unit/mobile-wallet"],
  ],
  [
    "the paylink guard, not the VK rebuild",
    ["packages/contracts/contracts/paylink/src/main.nr"],
    [
      "drift/paylink",
      "postgres/email-registry",
      "sandbox/build-contracts",
      "sandbox/contracts-unit",
      "sandbox/fpc-helpers",
      "sandbox/front-core",
      "sandbox/sdk-tests",
      "sandbox/web-wallet",
      "sandbox/web-wallet-e2e",
      "unit/mobile-wallet",
    ],
  ],
  [
    "a postgres helper books postgres, not the sandbox",
    [".github/scripts/wait-for-anvil.sh"],
    ["ci/checks", "postgres/account-service", "postgres/email-registry"],
  ],
  [
    "the router proves itself here, never by spending a suite",
    [".github/workflows/ci.yml"],
    ["ci/checks"],
  ],
  ["the graph itself, likewise", [".github/scripts/ci-graph.mjs"], ["ci/checks"]],
  ["an infra workflow", [".github/workflows/upgrade-prod-core-infra.yml"], ["ci/checks"]],
  ["nothing changed", [], []],
]

for (const [name, files, expected] of CASES)
  test(name, () => assert.deepEqual(running(...files), [...expected].sort()))

test("the lockfile runs everything, the root manifest everything but macos", () => {
  assert.deepEqual(running("pnpm-lock.yaml"), jobIds.sort())
  assert.deepEqual(running("package.json"), jobIds.filter((j) => j !== "bbrn/parity").sort())
})

// ── Coverage of the tables themselves ───────────────────────────────────────────────────────

test("every workspace package and workflow is classified to itself", () => {
  for (const id of Object.keys(WORKSPACE_UNITS))
    assert.equal(classify(`${id}/probe.ts`), id, `${id} does not own its own directory`)
  for (const id of Object.keys(CI_UNITS))
    if (id.endsWith(".yml")) assert.equal(classify(id), id, `${id} does not own itself`)
})
