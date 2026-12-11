import assert from "node:assert/strict"
import { test } from "node:test"
import { toFailure, WalletError } from "../../dist/errors/index.js"

const oom = () => Object.assign(new Error("Out of memory"), { name: "RangeError" })

test("a WalletError keeps its code", () => {
  assert.equal(toFailure(new WalletError("tx.failed"), "unknown").code, "tx.failed")
})

test("the browser's out-of-memory failure is browser.outOfMemory, however deep its aggregates", () => {
  for (const error of [
    oom(),
    new AggregateError([new AggregateError([oom(), oom()]), new AggregateError([oom()])]),
  ])
    assert.equal(toFailure(error).code, "browser.outOfMemory")
})

test("a failure that is not wholly out of memory is unknown", () => {
  for (const error of [
    new AggregateError([oom(), new Error("boot failed")]),
    new AggregateError([], "Out of memory"),
    new Error("boot failed"),
  ])
    assert.equal(toFailure(error).code, "unknown")
})

test("a fallback names a foreign failure, out of memory included", () => {
  assert.equal(toFailure(oom(), "storage.unavailable").code, "storage.unavailable")
})
