import assert from "node:assert/strict"
import { test } from "node:test"
import { afterSignIn, asking, IDLE } from "./signIn.ts"

const REFUSED = { code: "account.unlockFailed", refusal: { name: "NoWallet", message: "No." } }

test("a sign-in that found the account leaves no message", () => {
  assert.deepEqual(afterSignIn({ ok: true, value: { address: "0x1" } }), IDLE)
})

test("a closed passkey sheet says so, for a screen that answers it", () => {
  assert.deepEqual(afterSignIn(undefined), { busy: false, closed: true })
})

test("a refused sign-in keeps its failure for the screen", () => {
  assert.deepEqual(afterSignIn({ ok: false, failure: REFUSED }), { busy: false, failure: REFUSED })
})

test("a sign-in runs from the time it was asked", () => {
  assert.deepEqual(asking(7), { busy: true, since: 7 })
})
