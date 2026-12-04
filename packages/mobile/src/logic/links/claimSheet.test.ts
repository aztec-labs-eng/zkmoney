import assert from "node:assert/strict"
import { test } from "node:test"
import type { LinkClaim } from "@obsidion/mobile-engine/protocol"
import type { EnginePayment } from "../payment/payment.ts"
import { claimEffect, claimStep, type ClaimContext } from "./claimSheet.ts"

const NOW = 1_000_000
/** A link whose window the page has yet to place by the chain's time. */
const SHUT: LinkClaim = {
  id: "l1",
  reading: false,
  status: "unclaimed",
  amount: { atomic: "25000000000000000000", symbol: "DAI", decimals: 18 },
  senderTag: "leo",
  signedIn: true,
}
const OPEN: LinkClaim = { ...SHUT, open: true }
const context: ClaimContext = { payment: undefined, remembered: true, asking: false }
const FAILURE = { code: "unknown" } as const
const PROVING: EnginePayment = { kind: "claimPaylink", amount: "25", since: NOW, step: "proving" }

test("places the paylink the page shows at the claim sheet's step", () => {
  const cases: [LinkClaim | undefined, Partial<ClaimContext>, object][] = [
    [undefined, {}, { kind: "reading" }],
    [{ ...OPEN, reading: true }, {}, { kind: "reading" }],
    [{ ...OPEN, refused: "emailLocked" }, {}, { kind: "refused", reason: "emailLocked" }],
    [{ ...OPEN, status: "claimed" }, {}, { kind: "taken" }],
    [{ ...OPEN, status: "expired" }, {}, { kind: "gone", reason: "expired" }],
    [{ ...OPEN, status: "retired" }, {}, { kind: "gone", reason: "retired" }],
    [{ ...OPEN, signedIn: false }, {}, { kind: "logIn" }],
    [{ ...OPEN, signedIn: false }, { remembered: false }, { kind: "noAccount" }],
    [{ ...SHUT, opensAt: NOW + 60_000 }, {}, { kind: "waiting", opensAt: NOW + 60_000 }],
    [SHUT, {}, { kind: "checking" }],
    [OPEN, {}, { kind: "ready", waitsForLast: false }],
    [{ ...SHUT, noteMissed: true }, {}, { kind: "unread" }],
    [{ ...SHUT, noteMissed: true, signedIn: false }, {}, { kind: "logIn" }],
    [{ ...OPEN, claim: { state: "running" } }, {}, { kind: "claiming", beat: "preparing" }],
    [
      { ...OPEN, claim: { state: "running" } },
      { payment: PROVING },
      { kind: "claiming", beat: "proving" },
    ],
    [
      { ...OPEN, claim: { state: "claimed", txHash: "0x1" } },
      {},
      { kind: "claiming", beat: "sending" },
    ],
    [
      { ...OPEN, claim: { state: "failed", failure: FAILURE } },
      {},
      { kind: "failed", failure: FAILURE },
    ],
    [OPEN, { refusal: FAILURE }, { kind: "failed", failure: FAILURE }],
    [OPEN, { refusal: { code: "aborted" } }, { kind: "ready", waitsForLast: false }],
    [
      { ...OPEN, claim: { state: "failed", failure: FAILURE } },
      { asking: true },
      { kind: "claiming", beat: "preparing" },
    ],
  ]
  for (const [view, over, step] of cases) {
    assert.deepEqual(claimStep(view, { ...context, ...over }), step, JSON.stringify([view, over]))
  }
})

test("keeps Claim off until the chain's time opens the window, past the countdown's end", () => {
  const late = { ...SHUT, opensAt: NOW - 5_000 }
  assert.deepEqual(claimStep(late, context), { kind: "waiting", opensAt: NOW - 5_000 })
  assert.deepEqual(claimStep({ ...late, open: true }, context), {
    kind: "ready",
    waitsForLast: false,
  })
})

test("shows a claim the node may hold as sending, until its Operation fails", () => {
  const sent: LinkClaim = { ...OPEN, claim: { state: "sent" } }
  const DROPPED = { code: "tx.dropped" } as const
  const at = (payment: EnginePayment | undefined) =>
    claimStep(sent, { ...context, payment, refusal: FAILURE })
  const cases: [EnginePayment | undefined, object][] = [
    [undefined, { kind: "claiming", beat: "sending" }],
    [
      { ...PROVING, step: "sent", txHash: "0x1" },
      { kind: "claiming", beat: "sending" },
    ],
    [
      { ...PROVING, step: "settled", txHash: "0x1", inBlock: false },
      { kind: "claiming", beat: "sending" },
    ],
    [
      { ...PROVING, step: "settled", txHash: "0x1", inBlock: true },
      { kind: "claiming", beat: "sending" },
    ],
    [
      { ...PROVING, step: "failed", during: "sent", failure: DROPPED, txHash: "0x1" },
      { kind: "failed", failure: DROPPED },
    ],
  ]
  for (const [payment, step] of cases) assert.deepEqual(at(payment), step, JSON.stringify(payment))
})

test("keeps Claim off while the last payment has yet to land", () => {
  const send = { kind: "send", amount: "5", tag: "alex", since: NOW } as const
  const landing: EnginePayment = { ...send, step: "sent", txHash: "0x2" }
  const landed: EnginePayment = { ...send, step: "settled", txHash: "0x2", inBlock: true }
  assert.deepEqual(claimStep(OPEN, { ...context, payment: landing }), {
    kind: "ready",
    waitsForLast: true,
  })
  assert.deepEqual(claimStep(OPEN, { ...context, payment: landed }), {
    kind: "ready",
    waitsForLast: false,
  })
})

test("signs the paylink's amount as money in while the link can still be claimed", () => {
  const signedIn = (view: LinkClaim, more: Partial<ClaimContext> = {}) =>
    claimEffect(claimStep(view, { ...context, ...more }))
  assert.equal(signedIn(OPEN), "credit")
  assert.equal(signedIn({ ...SHUT, opensAt: NOW + 60_000 }), "credit")
  assert.equal(signedIn({ ...OPEN, signedIn: false }), "credit")
  assert.equal(signedIn(OPEN, { refusal: FAILURE }), "credit")
  assert.equal(signedIn({ ...OPEN, status: "claimed" }), "none")
  assert.equal(signedIn({ ...OPEN, status: "expired" }), "none")
  assert.equal(signedIn({ ...OPEN, refused: "emailLocked" }), "none")
})
