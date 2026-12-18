import assert from "node:assert/strict"
import { test } from "node:test"
import {
  debugText,
  failureTile,
  failureWords,
  offersReport,
  paymentFailed,
  splitWords,
  wordsTile,
} from "../../../src/logic/failure/failure.ts"

const WORDS = {
  byCode: { "config.invalid": "settings" },
  unreachable: "offline",
  fallback: "fallback",
}
const REFUSAL = { name: "passkey.noWallet", message: "the wallet's own words" }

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

const TILES = {
  byCode: {
    "tx.failed": { title: "Money not sent", body: "Your money is still in your Wallet." },
    "operation.running": { title: "Another payment is on its way", tone: "warn" as const },
    "config.invalid": "The app's settings are wrong. Update the app.",
  },
  unreachable: { title: "Can't reach the network", tone: "warn" as const },
  fallback: "Something went wrong.",
}

test("a coded failure's tile takes its title, line and tone, and a fault is red", () => {
  assert.deepEqual(failureTile({ code: "tx.failed" }, TILES), {
    title: "Money not sent",
    body: "Your money is still in your Wallet.",
    tone: "bad",
  })
  assert.deepEqual(failureTile({ code: "operation.running" }, TILES), {
    title: "Another payment is on its way",
    tone: "warn",
  })
})

test("a tile's words read as sentences where the app shows a line", () => {
  assert.equal(
    failureWords({ code: "tx.failed" }, TILES),
    "Money not sent. Your money is still in your Wallet.",
  )
})

test("plain words make a red tile, split after their first sentence", () => {
  assert.deepEqual(failureTile({ code: "config.invalid" }, TILES), {
    title: "The app's settings are wrong",
    body: "Update the app.",
    tone: "bad",
  })
  assert.deepEqual(failureTile({ code: "scan.incomplete" }, TILES), {
    title: "Something went wrong",
    tone: "bad",
  })
})

test("a network that did not answer gets its own tile, whatever its code", () => {
  assert.deepEqual(failureTile({ code: "tx.failed", unreachable: true }, TILES), {
    title: "Can't reach the network",
    tone: "warn",
  })
})

test("a passkey refusal's tile keeps the wallet's words", () => {
  assert.deepEqual(failureTile({ code: "tx.failed", refusal: REFUSAL }, TILES), {
    title: REFUSAL.message,
    tone: "bad",
  })
})

test("a caller's own words make a red tile, amber when the network did not answer, or the tone it sets", () => {
  const tone = (failure: { code: string; unreachable?: true }, set?: "bad") =>
    wordsTile("Not created. Try again.", failure, set).tone
  assert.equal(tone({ code: "tx.failed" }), "bad")
  assert.equal(tone({ code: "tx.failed", unreachable: true }), "warn")
  assert.equal(tone({ code: "tx.failed", unreachable: true }, "bad"), "bad")
})

test("a fault's tile offers Report, and a wait or a result by its code does not, whatever the words", () => {
  const amber = wordsTile("Moved nothing.", { code: "tx.failed" }, "warn")
  assert.equal(offersReport({ code: "tx.failed" }, TILES, amber), true)
  assert.equal(offersReport({ code: "operation.running" }, TILES, amber), false)
  const fallback = failureTile({ code: "scan.incomplete" }, TILES)
  assert.equal(offersReport({ code: "scan.incomplete" }, TILES, fallback), true)
})

const splitCases: [words: string, split: ReturnType<typeof splitWords>][] = [
  ["One sentence.", { title: "One sentence" }],
  ["A question?", { title: "A question?" }],
  ["No full stop", { title: "No full stop" }],
  ["First one. Then two. Then three.", { title: "First one", body: "Then two. Then three." }],
  ["You have $4,820.15. Enter less.", { title: "You have $4,820.15", body: "Enter less." }],
]

for (const [words, split] of splitCases) {
  test(`"${words}" splits into a title and a line`, () => {
    assert.deepEqual(splitWords(words), split)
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

test("a payment that went and failed takes its outcome, and a refusal or a worded code keeps its tile", () => {
  const cases: [failure: Parameters<typeof paymentFailed>[0], failed: boolean][] = [
    [{ code: "tx.failed" }, true],
    [{ code: "prover.crashed" }, true],
    [{ code: "operation.running" }, false],
    [{ code: "tx.failed", unreachable: true }, false],
    [{ code: "prover.crashed", refusal: REFUSAL }, false],
  ]
  for (const [failure, failed] of cases)
    assert.equal(paymentFailed(failure, TILES), failed, failure.code)
})
