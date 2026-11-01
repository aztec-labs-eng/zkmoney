import assert from "node:assert/strict"
import { test } from "node:test"
import { suites, validateSuites } from "../src/suites.mjs"
import { ciMatrix } from "../src/ci-matrix.mjs"

test("CI gives ordinary and migration suites independent stacks", () => {
  const matrix = ciMatrix()
  assert.deepEqual(
    matrix.map((job) => job.name),
    ["ordinary", "migration"],
  )
  assert.equal(matrix[0].mode, "ordinary")
  assert.equal(matrix[0].specs, "")
  assert.equal(matrix[1].mode, "")
  assert.deepEqual(matrix[1].specs.split(" "), ["migration/detection.spec.ts"])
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
        suites.map((s) => (s.id === "sdk-direct-relayer" ? { ...s, path: "missing.test.ts" } : s)),
      ),
    /Unknown/,
  )
})

test("migration cannot enter the ordinary pool, and only clock-moving suites jump", () => {
  assert.throws(() =>
    validateSuites(suites.map((s) => (s.id === "migration" ? { ...s, phase: "ordinary" } : s))),
  )
  for (const id of ["payments-paylink", "onboarding-smoke"])
    assert.throws(
      () => validateSuites(suites.map((s) => (s.id === id ? { ...s, jump: !s.jump } : s))),
      /jump/,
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
