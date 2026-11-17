import assert from "node:assert/strict"
import { test } from "node:test"
import { afterSignOut } from "./signOut.ts"

const DELETE_FAILED = { code: "unknown", detail: "the delete failed" }
const NOT_REACHED = { code: "wallet.notReady", detail: "no page" }

test("an answered sign-out leaves, since the page reloads whether or not its delete worked", () => {
  assert.deepEqual(afterSignOut({ ok: true, value: null }), { leaving: true })
  assert.deepEqual(afterSignOut({ ok: false, failure: DELETE_FAILED }), {
    leaving: true,
    dataStayed: DELETE_FAILED,
  })
})

test("a page that could not be asked keeps the account signed in", () => {
  assert.deepEqual(afterSignOut({ ok: false, failure: NOT_REACHED }), {
    leaving: false,
    failure: NOT_REACHED,
  })
})
