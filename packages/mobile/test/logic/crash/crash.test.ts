import assert from "node:assert/strict"
import { test } from "node:test"
import { crashOf } from "../../../src/logic/crash/crash.ts"

test("a crash keeps the error's name and at most 300 characters of its message", () => {
  assert.deepEqual(crashOf(new TypeError("undefined is not a function")), {
    name: "TypeError",
    message: "undefined is not a function",
  })
  assert.equal(crashOf(new Error("x".repeat(400))).message.length, 300)
})

test("whatever was thrown, a crash reads it without throwing", () => {
  assert.deepEqual(crashOf("boom"), { name: "string", message: "boom" })
  assert.deepEqual(crashOf(undefined), { name: "undefined", message: "undefined" })
  const hostile = {
    toString() {
      throw new Error("no")
    },
  }
  assert.deepEqual(crashOf(hostile), { name: "unknown", message: "" })
})
