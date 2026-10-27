import assert from "node:assert/strict"
import { test } from "node:test"
import { suites, validateSuites } from "../src/suites.mjs"
import { ciMatrix } from "../src/ci-matrix.mjs"

test("CI gives ordinary, expiry and migration suites independent stacks", () => {
  const matrix = ciMatrix()
  assert.deepEqual(
    matrix.map((job) => job.name),
    ["ordinary", "expiry", "migration"],
  )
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

test("only an ordinary suite may move to the expiry shard", () => {
  const moved = suites.filter((s) => s.shard)
  assert.ok(moved.length > 0 && moved.every((s) => s.phase === "ordinary" && s.shard === "expiry"))
  assert.throws(
    () => validateSuites(suites.map((s) => (s.id === "migration" ? { ...s, shard: "expiry" } : s))),
    /expiry shard/,
  )
  assert.throws(
    () =>
      validateSuites(
        suites.map((s) => (s.id === "payments-send" ? { ...s, shard: "ordinary" } : s)),
      ),
    /expiry shard/,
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
