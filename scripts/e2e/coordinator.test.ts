import assert from "node:assert/strict"
import { test } from "node:test"
import { suiteHandle } from "./suite-client.js"

test("fixture handles separate run attempts, suites and cases", () => {
  const old = { run: process.env.E2E_RUN_KEY, suite: process.env.E2E_SUITE_ID }
  try {
    process.env.E2E_RUN_KEY = "123-1"
    process.env.E2E_SUITE_ID = "a"
    const first = suiteHandle("creator")
    assert.equal(first, suiteHandle("creator"))
    assert.notEqual(first, suiteHandle("recipient"))
    process.env.E2E_SUITE_ID = "b"
    assert.notEqual(first, suiteHandle("creator"))
    process.env.E2E_SUITE_ID = "a"
    process.env.E2E_RUN_KEY = "123-2"
    assert.notEqual(first, suiteHandle("creator"))
  } finally {
    if (old.run === undefined) delete process.env.E2E_RUN_KEY
    else process.env.E2E_RUN_KEY = old.run
    if (old.suite === undefined) delete process.env.E2E_SUITE_ID
    else process.env.E2E_SUITE_ID = old.suite
  }
})

test("a handle is a registrable tag", () => {
  for (const id of ["pw", "pwfree", "pplaptop-roaming"]) {
    const handle = suiteHandle(id)
    assert.match(handle, /^[a-z0-9_-]+$/)
    assert.ok(handle.length <= 32)
  }
})
