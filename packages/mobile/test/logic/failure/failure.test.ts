import assert from "node:assert/strict"
import { test } from "node:test"
import { debugText, failureWords } from "../../../src/logic/failure/failure.ts"

const WORDS = {
  byCode: { "config.invalid": "settings" },
  unreachable: "offline",
  fallback: "fallback",
}
const REFUSAL = { name: "NoWalletForPasskeyError", message: "the wallet's own words" }

test("a failure is worded by its code, and an unknown code by the fallback", () => {
  assert.equal(failureWords({ code: "config.invalid" }, WORDS), "settings")
  assert.equal(failureWords({ code: "scan.incomplete" }, WORDS), "fallback")
})

test("a network that did not answer says so, whatever its code", () => {
  assert.equal(failureWords({ code: "config.invalid", unreachable: true }, WORDS), "offline")
  assert.equal(failureWords({ code: "timeout", unreachable: true }, WORDS), "offline")
})

test("a passkey refusal keeps the wallet's words, whatever its code", () => {
  assert.equal(failureWords({ code: "config.invalid", refusal: REFUSAL }, WORDS), REFUSAL.message)
})

const debugCases: [what: string, failure: Parameters<typeof debugText>[0], text: string][] = [
  ["a bare code", { code: "invariant" }, "invariant"],
  ["a code with its detail", { code: "invariant", detail: "why" }, "invariant: why"],
  ["a refusal by its name", { code: "unknown", detail: "words", refusal: REFUSAL }, REFUSAL.name],
]

for (const [what, failure, text] of debugCases) {
  test(`a development build shows ${what}`, () => {
    assert.equal(debugText(failure), text)
  })
}
