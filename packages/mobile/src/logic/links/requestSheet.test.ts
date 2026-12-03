import assert from "node:assert/strict"
import { test } from "node:test"
import type { LinkRequest } from "@obsidion/mobile-engine/protocol"
import { requestStep, type RequestContext, type RequestStep } from "./requestSheet.ts"

/** A request link whose checks passed, for an account signed in. */
const READY: LinkRequest = {
  id: "r1",
  reading: false,
  tag: "alice",
  amount: "25",
  note: "Lunch",
  pay: { requestId: "0x01", requesterPin: "0x0a" },
  signedIn: true,
}
const context: RequestContext = { remembered: true }

test("places the request link the page shows at its sheet's step", () => {
  const cases: [LinkRequest | undefined, Partial<RequestContext>, RequestStep][] = [
    [undefined, {}, { kind: "reading" }],
    [{ id: "r1", reading: true, signedIn: true }, {}, { kind: "reading" }],
    [{ id: "r1", reading: false, refused: "unreadable", signedIn: true }, {}, { kind: "refused" }],
    [{ ...READY, pay: undefined, problem: "expired" }, {}, { kind: "problem", problem: "expired" }],
    [{ ...READY, pay: undefined, failed: true }, {}, { kind: "failed" }],
    [
      { ...READY, own: { link: "https://zk.money/request#f" } },
      {},
      { kind: "own", link: "https://zk.money/request#f" },
    ],
    [
      { ...READY, pay: undefined, problem: "expired", own: { link: "https://zk.money/request#f" } },
      {},
      { kind: "problem", problem: "expired", own: "https://zk.money/request#f" },
    ],
    [
      READY,
      {},
      {
        kind: "ready",
        tag: "alice",
        request: { id: "0x01", amount: "25", note: "Lunch", requesterPin: "0x0a" },
      },
    ],
  ]
  for (const [view, given, step] of cases)
    assert.deepEqual(requestStep(view, { ...context, ...given }), step)
})

test("a request for any amount leaves the amount to the pay sheet", () => {
  const { amount: _, note: __, ...any } = READY
  assert.deepEqual(requestStep({ ...any, pay: { requestId: "0x01" } }, context), {
    kind: "ready",
    tag: "alice",
    request: { id: "0x01", amount: "" },
  })
})

test("a phone signed out logs in as the account it remembers, else hands the link to the browser", () => {
  const out = { ...READY, signedIn: false }
  assert.deepEqual(requestStep(out, context), { kind: "logIn" })
  assert.deepEqual(requestStep(out, { remembered: false }), { kind: "noAccount" })
  // The checks need no account, so their answer shows before any sign-in.
  assert.deepEqual(requestStep({ ...out, pay: undefined, problem: "expired" }, context), {
    kind: "problem",
    problem: "expired",
  })
})
