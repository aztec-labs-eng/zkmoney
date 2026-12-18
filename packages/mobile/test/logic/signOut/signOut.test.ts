import assert from "node:assert/strict"
import { test } from "node:test"
import type { EnginePayment } from "../../../src/logic/payment/payment.ts"
import { afterSignOut, lostByLogOut, stoppedByLogOut } from "../../../src/logic/signOut/signOut.ts"

const DELETE_FAILED = { code: "unknown", detail: "the delete failed" }
const NOT_REACHED = { code: "wallet.notReady", detail: "no page" }

test("an answered sign-out leaves, since the page reloads whether or not its delete worked", () => {
  assert.deepEqual(afterSignOut({ ok: true, value: null }), { leaving: true })
  assert.deepEqual(afterSignOut({ ok: false, failure: DELETE_FAILED }), {
    leaving: true,
    dataStayed: DELETE_FAILED,
  })
})

test("a page that could not be asked, went away before it replied, or a native failure keeps the account signed in", () => {
  const nativeFailure = { code: "native.refused", detail: "signOut takes no signature" }
  for (const failure of [NOT_REACHED, { code: "wallet.lost", detail: "page gone" }, nativeFailure])
    assert.deepEqual(
      afterSignOut({ ok: false, failure }),
      { leaving: false, failure },
      failure.code,
    )
})

test("Log out waits for a payment the page still proves or sends, and names it", () => {
  const send = { kind: "send", amount: "25", tag: "leo", since: 0 } as const
  for (const step of ["preparing", "passkey", "proving", "sending"] as const) {
    assert.deepEqual(
      stoppedByLogOut({ ...send, step }),
      { kind: "send", amount: "$25.00", tag: "leo" },
      step,
    )
  }
  assert.deepEqual(
    stoppedByLogOut({ kind: "createPaylink", amount: "10.5", since: 0, step: "proving" }),
    { kind: "createPaylink", amount: "$10.50" },
  )
  assert.deepEqual(
    stoppedByLogOut({ kind: "withdraw", amount: "40", address: "0xab", since: 0, step: "sending" }),
    { kind: "withdraw", amount: "$40.00" },
  )
  // A move names its direction, which Log out's words take.
  assert.deepEqual(
    stoppedByLogOut({ kind: "moveSavings", amount: "500", move: "out", since: 0, step: "proving" }),
    { kind: "moveSavings", amount: "$500.00", move: "out" },
  )
  // A paylink's cancel returns its money: Log out names it as a cancel, not as a create.
  assert.deepEqual(
    stoppedByLogOut({ kind: "cancelPaylink", amount: "5", since: 0, step: "sending" }),
    { kind: "cancelPaylink", amount: "$5.00" },
  )
})

test("Log out goes ahead once the node has the payment, and for none", () => {
  const send = { kind: "send", amount: "25", tag: "leo", since: 0 } as const
  const after: EnginePayment[] = [
    { ...send, step: "sent", txHash: "0x1" },
    { ...send, step: "settled", txHash: "0x1", inBlock: false },
    { ...send, step: "failed", during: "proving", failure: { code: "unknown" } },
    // A paylink's claim runs on its own sheet, and pays into the account.
    { kind: "claimPaylink", amount: "5", since: 0, step: "proving" },
  ]
  for (const payment of after) assert.equal(stoppedByLogOut(payment), undefined, payment.step)
  assert.equal(stoppedByLogOut(undefined), undefined)
})

test("Log out loses an account whose @tag never registered, so the phone forgets its passkey", () => {
  const remembered = [
    { tag: "new-otter", credentialId: "cred-new" },
    { tag: "leo", credentialId: "cred-leo" },
  ]
  assert.equal(lostByLogOut({ tag: "new-otter", unregistered: true }, remembered), "cred-new")
  assert.equal(lostByLogOut({ tag: "new-otter" }, remembered), undefined)
  assert.equal(lostByLogOut({ tag: "mia", unregistered: true }, remembered), undefined)
  assert.equal(lostByLogOut(undefined, remembered), undefined)
})
