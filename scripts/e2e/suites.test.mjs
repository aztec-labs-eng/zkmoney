import assert from "node:assert/strict"
import { test } from "node:test"
import { suites, validateSuites } from "./suites.mjs"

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
  for (const id of [
    "migration",
    "payments-paylink",
    "paylink-swap-claim",
    "paylink-swap-visitor",
  ]) {
    assert.throws(() =>
      validateSuites(suites.map((s) => (s.id === id ? { ...s, phase: "ordinary" } : s))),
    )
  }
  assert.throws(
    () => validateSuites(suites.map((s) => (s.phase === "expiry" ? { ...s, order: 1 } : s))),
    /Expiry orders/,
  )
})
