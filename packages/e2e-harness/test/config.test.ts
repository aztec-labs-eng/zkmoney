import assert from "node:assert/strict"
import { test } from "node:test"
import { loadRunConfig } from "../src/run/config.js"

test("E2E_TIMEOUT_FACTOR scales the run deadlines and rejects other values", () => {
  assert.equal(loadRunConfig([], {}).timeoutFactor, 1)
  assert.equal(loadRunConfig([], { E2E_TIMEOUT_FACTOR: "2" }).timeoutFactor, 2)
  for (const factor of ["0", "1.5", "5", "two"])
    assert.throws(() => loadRunConfig([], { E2E_TIMEOUT_FACTOR: factor }), /E2E_TIMEOUT_FACTOR/)
})
