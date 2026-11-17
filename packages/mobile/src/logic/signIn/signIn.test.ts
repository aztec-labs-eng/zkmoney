import assert from "node:assert/strict"
import { test } from "node:test"
import { afterSignIn, IDLE } from "./signIn.ts"

const REFUSED = { code: "account.unlockFailed", refusal: { name: "NoWallet", message: "No." } }

test("a sign-in that found the account, and a dismissed sheet, leave no message", () => {
  assert.deepEqual(afterSignIn({ ok: true, value: { address: "0x1" } }), IDLE)
  assert.deepEqual(afterSignIn(undefined), IDLE)
})

test("an account on a retired rollup leaves the upgrade notice", () => {
  assert.deepEqual(afterSignIn({ ok: true, value: { retired: true } }), {
    busy: false,
    retired: true,
  })
})

test("a refused sign-in keeps its failure for the screen", () => {
  assert.deepEqual(afterSignIn({ ok: false, failure: REFUSED }), { busy: false, failure: REFUSED })
})
