import assert from "node:assert/strict"
import { test } from "node:test"
import { signUpUrl } from "./signUp.ts"

test("a staging or store build creates its accounts in its network's web wallet", () => {
  assert.equal(signUpUrl("staging.zk.money"), "https://wallet.staging.zk.money")
  assert.equal(signUpUrl("auth.zk.money"), "https://wallet.zk.money")
})

test("a sandbox build has no web wallet to send a sign-up to", () => {
  assert.equal(signUpUrl("localhost"), undefined)
  assert.equal(signUpUrl(undefined), undefined)
})
