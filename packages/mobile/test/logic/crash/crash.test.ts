import assert from "node:assert/strict"
import { test } from "node:test"
import { crashOf } from "../../../src/logic/crash/crash.ts"

const STACK = `
    at Balance (http://localhost:8081/index.bundle:1:2)
    at HomeScreen (http://localhost:8081/index.bundle:3:4)
    in Shell (created by Root)
    at Animated(View)
    in Root`

test("a crash keeps the error and the components' names, innermost first, and none of their files", () => {
  assert.deepEqual(crashOf(new TypeError("undefined is not a function"), STACK), {
    name: "TypeError",
    message: "undefined is not a function",
    components: "Balance < HomeScreen < Shell < Animated < Root",
  })
})

test("a crash keeps at most 12 components and 300 characters of its message", () => {
  const deep = Array.from({ length: 20 }, (_, i) => `    at C${i}`).join("\n")
  const crash = crashOf(new Error("x".repeat(400)), deep)
  assert.equal(crash.components.split(" < ").length, 12)
  assert.equal(crash.message.length, 300)
})

test("whatever was thrown, a crash reads it without throwing", () => {
  assert.deepEqual(crashOf("boom", undefined), { name: "string", message: "boom", components: "" })
  assert.deepEqual(crashOf(undefined, null), {
    name: "undefined",
    message: "undefined",
    components: "",
  })
  const hostile = {
    toString() {
      throw new Error("no")
    },
  }
  assert.deepEqual(crashOf(hostile), { name: "object", message: "", components: "" })
})
