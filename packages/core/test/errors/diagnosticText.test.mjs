import assert from "node:assert/strict"
import { test } from "node:test"
import { diagnosticText } from "../../dist/errors/index.js"

test("an error's text is its message, from any realm, else the value as a string", () => {
  for (const [value, text] of [
    [new TypeError("Failed to fetch"), "Failed to fetch"],
    // A DOMException from another realm fails `instanceof Error`, and still has its message.
    [
      { name: "InvalidStateError", message: "A request is already pending." },
      "A request is already pending.",
    ],
    ["Out of memory", "Out of memory"],
    [{ message: 42 }, "[object Object]"],
    [undefined, "undefined"],
  ])
    assert.equal(diagnosticText(value), text)
})

test("a value without text reads as the fallback, when the caller gives one", () => {
  assert.equal(diagnosticText({ reason: 7 }, "message", "the card"), "the card")
  assert.equal(diagnosticText(undefined, "message", "the card"), "the card")
  assert.equal(
    diagnosticText(new TypeError("Failed to fetch"), "message", "the card"),
    "Failed to fetch",
  )
})

test("an object whose message getter throws reads as a string", (t) => {
  t.mock.method(console, "warn", () => {})
  const hostile = Object.defineProperty({}, "message", {
    get: () => {
      throw new Error("getter")
    },
  })
  assert.equal(diagnosticText(hostile), "[object Object]")
})

test("viem's details field holds the wrapped error's text", () => {
  const wrapped = Object.assign(new Error("Request failed.\n\nDetails: User rejected"), {
    details: "User rejected",
  })
  assert.equal(diagnosticText(wrapped, "details"), "User rejected")
  assert.equal(diagnosticText(new Error("no details"), "details"), "Error: no details")
})
