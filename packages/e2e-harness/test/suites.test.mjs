import assert from "node:assert/strict"
import { test } from "node:test"
import { suites, validateSuites } from "../src/suites.mjs"
import {
  ciMatrix,
  coverageCheck,
  coverageSelection,
  describeCoverage,
  describeCoverageCheck,
  describeMatrix,
  fullReason,
} from "../src/ci-matrix.mjs"

test("CI gives ordinary, expiry and migration suites independent stacks", () => {
  const matrix = ciMatrix()
  assert.deepEqual(
    matrix.map((job) => job.name),
    ["ordinary", "expiry", "migration"],
  )
  assert.ok(matrix.every((job) => job.suites === ""))
  assert.equal(matrix[0].mode, "ordinary")
  assert.equal(matrix[0].specs, "")
  assert.equal(matrix[1].mode, "expiry")
  assert.equal(matrix[1].specs, "")
  assert.equal(matrix[2].mode, "")
  assert.deepEqual(matrix[2].specs.split(" "), ["migration/detection.spec.ts"])
  assert.deepEqual(
    ciMatrix("canary").map((job) => job.name),
    ["canary", "migration"],
  )
  assert.equal(ciMatrix("canary")[0].mode, "canary")
  assert.throws(() => ciMatrix("isolated"), /Unknown E2E mode/)
})

const plan = (changedFiles, overrides = {}) => ({
  version: 6,
  source: { base: null, workingTree: false, all: false },
  changedFiles,
  workspaceGlobalFiles: [],
  outsideWorkspaceFiles: [],
  ...overrides,
})

test("smoke runs the canaries alone for a product change", () => {
  const matrix = ciMatrix("smoke", plan(["packages/web-wallet/src/App.tsx"]))
  assert.deepEqual(matrix, [{ name: "smoke", mode: "canary", specs: "", suites: "" }])
  assert.match(describeMatrix(matrix, "smoke", plan([])), /Deferred to the full tier/)
})

test("smoke adds every suite whose spec the diff changes", () => {
  const matrix = ciMatrix(
    "smoke",
    plan([
      "packages/web-wallet/e2e/payments/send.spec.ts",
      "packages/web-wallet/e2e/bridge/deposit.spec.ts",
      "packages/sdk/test/sandbox/skySavings.relayer.test.ts",
      "packages/web-wallet/e2e/paylink-swap/claim.spec.ts",
      "packages/web-wallet/e2e/migration/detection.spec.ts",
    ]),
  )
  assert.deepEqual(
    matrix.map((job) => job.name),
    ["smoke", "expiry", "migration"],
  )
  // A changed canary is already in the smoke run.
  assert.deepEqual(matrix[0].suites.split(" "), ["payments-send", "sdk-sky-savings"])
})

test("smoke falls back to the complete inventory when the diff reaches every suite", () => {
  const full = ciMatrix("shared")
  for (const [name, input] of [
    ["missing plan", undefined],
    ["unknown version", { ...plan([]), version: 5 }],
    ["fail-open", plan([], { source: { all: true } })],
    ["global input", plan(["pnpm-lock.yaml"], { workspaceGlobalFiles: ["pnpm-lock.yaml"] })],
    ["unknown input", plan(["mystery"], { outsideWorkspaceFiles: ["mystery"] })],
    ["harness", plan(["packages/e2e-harness/src/run/suites.ts"])],
    ["shared e2e helper", plan(["packages/web-wallet/e2e/support/wallet.ts"])],
    ["playwright config", plan(["packages/web-wallet/playwright.config.ts"])],
    ["oxide pin", plan(["vendor/oxide"])],
    ["sandbox bring-up", plan(["scripts/dev-env/sandbox-up.sh"])],
    ["fixture coordinator", plan(["packages/sdk/test/shared-stack/server.ts"])],
    ["SDK relayer helper", plan(["packages/sdk/test/utils/liveSkySandbox.ts"])],
  ]) {
    assert.deepEqual(ciMatrix("smoke", input), full, name)
    assert.ok(fullReason(input), name)
  }
  assert.equal(fullReason(plan(["docs/README.md"])), null)
})

test("every browser spec and SDK relayer suite is scheduled exactly once", () => {
  assert.equal(validateSuites(), suites)
  assert.throws(() => validateSuites(suites.slice(1)), /Unscheduled/)
  assert.throws(() => validateSuites([...suites, suites[0]]), /duplicate/)
  assert.throws(
    () =>
      validateSuites(
        suites.map((s) => (s.id === "sdk-email-relayer" ? { ...s, path: "missing.test.ts" } : s)),
      ),
    /Unknown/,
  )
})

test("migration and warp scenarios cannot enter the ordinary pool", () => {
  for (const id of ["migration", "payments-paylink", "paylink-swap-claim", "paylink-swap-visitor"])
    assert.throws(() =>
      validateSuites(suites.map((s) => (s.id === id ? { ...s, phase: "ordinary" } : s))),
    )
  assert.throws(
    () => validateSuites(suites.map((s) => (s.phase === "expiry" ? { ...s, order: 1 } : s))),
    /Expiry orders/,
  )
})

test("a canary run is a strict, non-empty subset of the shared group", () => {
  const canary = suites.filter((s) => s.canary)
  assert.ok(canary.length > 0)
  assert.ok(canary.every((s) => s.phase === "ordinary"))
})

test("every measured duration names an ordinary suite", async () => {
  const { default: durations } = await import("../durations.json", { with: { type: "json" } })
  const ordinary = new Set(suites.filter((s) => s.phase === "ordinary").map((s) => s.id))
  for (const id of Object.keys(durations)) assert.ok(ordinary.has(id), `unknown suite ${id}`)
})

const now = Date.parse("2026-10-26T00:00:00Z")
const coverageMap = (entries, captured = "2026-10-25T00:00:00Z") => ({
  version: 1,
  branch: "next",
  suites: Object.fromEntries(
    suites
      .filter((suite) => suite.runner === "playwright" && suite.phase !== "preflight")
      .map((suite) => [suite.id, { commit: "c", captured, files: entries[suite.id] ?? [] }]),
  ),
})

test("coverage selects the suites that executed a changed file", () => {
  const map = coverageMap({
    "payments-send": ["packages/web-wallet/src/Pay.tsx", "packages/front-core/src/a.ts"],
    "payments-request": ["packages/web-wallet/src/Pay.tsx"],
    "bridge-withdraw": ["packages/front-core/src/a.ts"],
  })
  const selection = coverageSelection(
    plan(["packages/web-wallet/src/Pay.tsx", "README.md", "packages/web-wallet/src/Pay.test.tsx"], {
      documentationFiles: ["README.md"],
      affectedPackages: ["web-wallet"],
    }),
    map,
    now,
  )
  assert.deepEqual(selection, { fullReason: null, suites: ["payments-send", "payments-request"] })
  assert.match(describeCoverage(selection), /Would run 2 of \d+ suites/)
})

test("coverage fails open on a file no suite executed", () => {
  const selection = coverageSelection(
    plan(["packages/backend/account-service/src/x.ts"], { affectedPackages: [] }),
    coverageMap({}),
    now,
  )
  assert.equal(
    selection.fullReason,
    "packages/backend/account-service/src/x.ts is not in the coverage map",
  )
  assert.match(describeCoverage(selection), /Would run the full inventory/)
  assert.equal(coverageSelection(plan([]), undefined, now).fullReason, "no coverage map")
  assert.match(
    coverageSelection(plan([], { source: { all: true } }), coverageMap({}), now).fullReason,
    /diff/,
  )
})

test("coverage keeps graph selection for unmeasured suites", () => {
  const stale = coverageMap({ "payments-send": ["a.ts"] }, "2026-10-01T00:00:00Z")
  const selection = coverageSelection(plan(["a.ts"], { affectedPackages: [] }), stale, now)
  assert.equal(selection.fullReason, "a.ts is not in the coverage map")

  const map = coverageMap({ "payments-send": ["a.ts"] })
  delete map.suites["savings-balances"]
  const relayer = suites.filter((suite) => suite.runner === "vitest").map((suite) => suite.id)
  assert.deepEqual(
    coverageSelection(plan(["a.ts"], { affectedPackages: ["@obsidion/sdk"] }), map, now).suites,
    ["payments-send", "savings-balances", ...relayer],
  )
  assert.deepEqual(coverageSelection(plan(["a.ts"], { affectedPackages: [] }), map, now).suites, [
    "payments-send",
    "savings-balances",
  ])
})

test("a miss is a failed suite outside the selection and the canaries", () => {
  const selection = { fullReason: null, suites: ["payments-send"] }
  const all = suites.filter((suite) => ["ordinary", "expiry"].includes(suite.phase))
  const results = [
    ...all.map((suite) => ({ id: suite.id, status: "passed", finished: 1 })),
    { id: "bridge-withdraw", status: "failed", finished: 2 },
    { id: "payments-send", status: "failed", finished: 2 },
    // A rerun that passed replaces the earlier failure.
    { id: "savings-balances", status: "failed", finished: 0 },
  ]
  const check = coverageCheck(selection, results)
  assert.deepEqual(check, {
    failed: ["bridge-withdraw", "payments-send"],
    misses: ["bridge-withdraw"],
    missing: [],
  })
  assert.deepEqual(coverageCheck({ fullReason: "x", suites: [] }, results).misses, [])

  const tolerated = coverageCheck(selection, [
    ...results,
    { id: "bridge-withdraw", status: "tolerated", finished: 3 },
  ])
  assert.deepEqual(tolerated.misses, [])

  const group = coverageCheck({ fullReason: null, suites: ["payments-paylink"] }, [
    ...results,
    { id: "paylink-swap-claim", status: "failed", finished: 3 },
  ])
  assert.ok(!group.misses.includes("paylink-swap-claim"))
})

test("the miss report says when results are missing", () => {
  const selection = { fullReason: null, suites: [] }
  assert.match(describeCoverageCheck(coverageCheck(selection, [])), /measured nothing/)
  const partial = coverageCheck(selection, [{ id: "payments-send", status: "passed", finished: 1 }])
  assert.match(describeCoverageCheck(partial), /comparison is incomplete/)
})

test("repository-only inputs never widen the coverage selection", () => {
  const map = coverageMap({ "payments-send": ["packages/web-wallet/src/Pay.tsx"] })
  const changed = plan([".github/workflows/ci.yml", "packages/web-wallet/src/Pay.tsx"], {
    repositoryFiles: [".github/workflows/ci.yml"],
    affectedPackages: [],
  })
  assert.deepEqual(coverageSelection(changed, map, now), {
    fullReason: null,
    suites: ["payments-send"],
  })
})
