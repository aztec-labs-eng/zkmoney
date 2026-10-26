import assert from "node:assert/strict"
import { test } from "node:test"
import { suites, validateSuites } from "../src/suites.mjs"
import { ciMatrix, describeMatrix, fullReason } from "../src/ci-matrix.mjs"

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
