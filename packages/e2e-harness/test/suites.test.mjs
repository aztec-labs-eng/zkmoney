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
  captured: "2026-10-25T00:00:00Z",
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
  assert.deepEqual(selection, {
    fullReason: null,
    suites: ["payments-send", "payments-request"],
    hot: [],
  })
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
    sample: true,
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
    hot: [],
  })
})

test("a stale coverage map fails open and names its age", () => {
  const map = coverageMap({ "payments-send": ["a.ts"] })
  const changed = plan(["a.ts"], { affectedPackages: [] })
  const later = Date.parse("2026-11-02T12:00:00Z")
  assert.equal(
    coverageSelection(changed, map, later).fullReason,
    "a coverage map last captured 8 days ago, past the 7-day cutoff",
  )
  assert.equal(coverageSelection(changed, map, later, { maxAgeDays: 10 }).fullReason, null)
  delete map.captured
  assert.match(coverageSelection(changed, map, now).fullReason, /no capture time/)
})

test("inputs coverage cannot see select the full inventory and name the rule", () => {
  const map = coverageMap({ "payments-send": ["packages/web-wallet/src/config/features.ts"] })
  for (const [path, rule] of [
    ["packages/web-wallet/.env.sandbox", /env file/],
    ["packages/contracts/contracts/deposit/src/main.nr", /Noir source/],
    ["packages/contracts/src/artifacts/Deposit.ts", /contract artifact/],
    ["packages/web-wallet/vite.config.ts", /Vite config/],
    ["packages/web-wallet/src/config/features.ts", /feature-flag defaults/],
    ["packages/tooling/sandbox-env/scripts/deployContracts.ts", /sandbox bring-up/],
  ]) {
    const selection = coverageSelection(plan([path], { affectedPackages: [] }), map, now)
    assert.match(selection.fullReason, rule, path)
    assert.match(describeCoverage(selection), /which coverage cannot see/, path)
  }
  assert.equal(
    coverageSelection(plan(["packages/contracts/src/ContractService.ts"]), map, now).fullReason,
    "packages/contracts/src/ContractService.ts is not in the coverage map",
  )
})

test("a pull request reruns the suites that failed on its previous run", () => {
  const map = coverageMap({ "payments-send": ["a.ts"] })
  const changed = plan(["a.ts"], { affectedPackages: [] })
  const previousResults = [
    { id: "bridge-withdraw", status: "failed", finished: 1 },
    // A passed retry replaces the earlier failure; a known flake is not a failure.
    { id: "savings-balances", status: "failed", finished: 1 },
    { id: "savings-balances", status: "passed", finished: 2 },
    { id: "payments-request", status: "tolerated", finished: 1 },
    { id: "retired-suite", status: "failed", finished: 1 },
  ]
  const selection = coverageSelection(changed, map, now, { previousResults })
  assert.deepEqual(selection.rerun, ["bridge-withdraw"])
  assert.ok(selection.suites.includes("bridge-withdraw"))
  assert.match(
    describeCoverage(selection),
    /failed on this pull request's previous run: bridge-withdraw/,
  )

  const none = coverageSelection(changed, map, now, { previousResults: [] })
  assert.equal(none.rerun, null)
  assert.match(describeCoverage(none), /previous run left no suite results/)
  assert.equal("rerun" in coverageSelection(changed, map, now), false)
})

test("a file most measured suites execute is labeled hot without changing the selection", () => {
  const playwright = suites.filter((s) => s.runner === "playwright" && s.phase !== "preflight")
  const entries = Object.fromEntries(playwright.map((s) => [s.id, ["shared.ts"]]))
  entries["payments-send"].push("pay.ts")
  const map = coverageMap(entries)
  const selection = coverageSelection(
    plan(["shared.ts", "pay.ts"], { affectedPackages: [] }),
    map,
    now,
  )
  assert.deepEqual(selection.hot, ["shared.ts"])
  assert.deepEqual(
    selection.suites,
    playwright.map((s) => s.id),
  )
  assert.match(
    describeCoverage(selection),
    /at least 90% of the measured suites, make this a near-full run: shared.ts/,
  )
  const one = coverageSelection(plan(["pay.ts"], { affectedPackages: [] }), map, now)
  assert.deepEqual(one.hot, [])
  assert.doesNotMatch(describeCoverage(one), /Hot files/)
})

test("only a measured run with a failure and complete results counts toward enforcement", () => {
  const all = suites.filter((suite) => ["ordinary", "expiry"].includes(suite.phase))
  const passed = all.map((suite) => ({ id: suite.id, status: "passed", finished: 1 }))
  const failing = [...passed, { id: "bridge-withdraw", status: "failed", finished: 2 }]
  const selection = { fullReason: null, suites: [] }
  const counted = coverageCheck(selection, failing)
  assert.equal(counted.sample, true)
  assert.match(
    describeCoverageCheck(counted),
    /counts toward the enforcement rule of no misses across 20/,
  )
  assert.equal(coverageCheck(selection, passed).sample, false)
  assert.equal(coverageCheck({ fullReason: "x", suites: [] }, failing).sample, false)
  assert.equal(coverageCheck(selection, failing.slice(1)).sample, false)
  assert.match(describeCoverageCheck(coverageCheck(selection, passed)), /does not count/)
})

test("smoke runs the coverage selection when a map was read", () => {
  const changed = plan(["packages/web-wallet/src/Pay.tsx"])
  const selection = { fullReason: null, suites: ["payments-send", "payments-paylink"] }
  const matrix = ciMatrix("smoke", changed, selection)
  assert.deepEqual(
    matrix.map((job) => [job.name, job.suites]),
    [
      ["smoke", "payments-send"],
      ["expiry", ""],
    ],
  )
  assert.match(describeMatrix(matrix, "smoke", changed, selection), /coverage map selects/)

  const unknown = { fullReason: "x.ts is not in the coverage map", suites: [] }
  assert.deepEqual(
    ciMatrix("smoke", changed, unknown).map((job) => job.name),
    ["ordinary", "expiry", "migration"],
  )
  assert.match(
    describeMatrix(ciMatrix("smoke", changed, unknown), "smoke", changed, unknown),
    /because of x.ts/,
  )
})

test("smoke without a map keeps selecting by changed specs", () => {
  const changed = plan(["packages/web-wallet/src/App.tsx"])
  const noMap = coverageSelection(changed, undefined, now)
  assert.deepEqual(ciMatrix("smoke", changed, noMap), ciMatrix("smoke", changed))
  assert.deepEqual(ciMatrix("smoke", changed, undefined), [
    { name: "smoke", mode: "canary", specs: "", suites: "" },
  ])
})

test("smoke runs the full inventory when a guard fails the selection open, and reruns failures", () => {
  const changed = plan(["a.ts"], { affectedPackages: [] })
  const stale = coverageMap({ "payments-send": ["a.ts"] })
  stale.captured = "2026-10-01T00:00:00Z"
  const full = ciMatrix("shared")
  assert.deepEqual(ciMatrix("smoke", changed, coverageSelection(changed, stale, now)), full)
  const flags = plan(["packages/web-wallet/src/config/features.ts"])
  assert.deepEqual(ciMatrix("smoke", flags, coverageSelection(flags, stale, now)), full)

  const map = coverageMap({ "payments-send": ["a.ts"] })
  const previousResults = [{ id: "bridge-withdraw", status: "failed", finished: 1 }]
  const selection = coverageSelection(changed, map, now, { previousResults })
  assert.ok(ciMatrix("smoke", changed, selection)[0].suites.split(" ").includes("bridge-withdraw"))
})
