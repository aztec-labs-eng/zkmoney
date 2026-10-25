import assert from "node:assert/strict"
import { test } from "node:test"
import { expectedSuites } from "../src/manifest.js"
import { loadRunConfig } from "../src/run/config.js"

test("a canary run adds the ordinary suites E2E_SUITES names", () => {
  const config = loadRunConfig(["canary"], { E2E_SUITES: "payments-send sdk-sky-savings" })
  assert.deepEqual(config.suites, ["payments-send", "sdk-sky-savings"])
  const ids = expectedSuites(config.mode, config.suites).map((suite) => suite.id)
  assert.ok(ids.includes("payments-send") && ids.includes("sdk-sky-savings"))
  assert.ok(ids.includes("onboarding-claim") && ids.includes("bridge-deposit"))
  assert.equal(ids.length, 4)
})

test("E2E_SUITES rejects unknown, non-ordinary and non-canary use", () => {
  assert.throws(() => loadRunConfig(["canary"], { E2E_SUITES: "nope" }), /no ordinary suite/)
  assert.throws(
    () => loadRunConfig(["canary"], { E2E_SUITES: "payments-paylink" }),
    /no ordinary suite/,
  )
  assert.throws(
    () => loadRunConfig(["ordinary"], { E2E_SUITES: "payments-send" }),
    /applies to canary/,
  )
  assert.deepEqual(loadRunConfig(["shared"], { E2E_SUITES: "" }).suites, [])
})
