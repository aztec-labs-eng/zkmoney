import assert from "node:assert/strict"
import { test } from "node:test"
import { debugText, failureWords } from "./failure.ts"

const WORDS = { byCode: { "wallet.notReady": "starting" }, fallback: "fallback" }
const REFUSAL = { name: "NoWalletForPasskeyError", message: "the wallet's own words" }

const wordCases: [what: string, failure: Parameters<typeof failureWords>[0], words: string][] = [
  ["the page's words", { code: "wallet.notReady", message: "the page's words" }, "the page's words"],
  ["an app-made failure by its code", { code: "wallet.notReady" }, "starting"],
  ["an app-made failure with no words by the fallback", { code: "scan.incomplete" }, "fallback"],
  [
    "a passkey refusal by its own words",
    { code: "unknown", message: "the page's words", refusal: REFUSAL },
    REFUSAL.message,
  ],
]

for (const [what, failure, words] of wordCases) {
  test(`a failure shows ${what}`, () => {
    assert.equal(failureWords(failure, WORDS), words)
  })
}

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
