import assert from "node:assert/strict"
import { test } from "node:test"
import type { LinkRequest } from "@obsidion/mobile-engine/protocol"
import {
  requestStep,
  type RequestContext,
  type RequestStep,
} from "../../../src/logic/links/requestSheet.ts"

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
const { amount: _, note: __, ...ANY_AMOUNT } = READY
const OUT = { ...READY, signedIn: false }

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
    // A request for any amount leaves the amount to the pay sheet.
    [
      { ...ANY_AMOUNT, pay: { requestId: "0x01" } },
      {},
      { kind: "ready", tag: "alice", request: { id: "0x01", amount: "" } },
    ],
    // A phone signed out logs in as the account it remembers, else hands the link to the browser.
    [OUT, {}, { kind: "logIn" }],
    [OUT, { remembered: false }, { kind: "noAccount" }],
    // The checks need no account, so their answer shows before any sign-in.
    [{ ...OUT, pay: undefined, problem: "expired" }, {}, { kind: "problem", problem: "expired" }],
  ]
  for (const [view, given, step] of cases)
    assert.deepEqual(requestStep(view, { ...context, ...given }), step)
})
