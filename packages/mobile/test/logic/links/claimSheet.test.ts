import assert from "node:assert/strict"
import { test } from "node:test"
import type { LinkClaim } from "@obsidion/mobile-engine/protocol"
import type { EnginePayment } from "../../../src/logic/payment/payment.ts"
import { claimStep, type ClaimContext } from "../../../src/logic/links/claimSheet.ts"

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
const dai = (atomic: string) => ({ atomic, symbol: "DAI", decimals: 18 })
const SPLIT = {
  tag: dai("0"),
  network: dai("1000000000000000000"),
  balance: dai("24000000000000000000"),
}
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
    [{ ...OPEN, signedIn: false }, { remembered: false }, { kind: "reading" }],
    [
      { ...OPEN, signedIn: false, signUp: { offer: "ticket", split: SPLIT } },
      { remembered: false },
      { kind: "signUp", offer: "ticket", split: SPLIT },
    ],
    [
      { ...OPEN, signedIn: false, signUp: { offer: "paid", split: SPLIT, why: "spent" } },
      { remembered: false },
      { kind: "signUp", offer: "paid", split: SPLIT, why: "spent" },
    ],
    [
      { ...SHUT, signedIn: false, signUp: { offer: "none", why: "short" } },
      { remembered: false },
      { kind: "signUp", offer: "none", why: "short" },
    ],
    [
      { ...OPEN, signedIn: false, signUp: { offer: "unread" } },
      { remembered: false },
      { kind: "unread" },
    ],
    [
      { ...OPEN, signedIn: false, signUp: { offer: "ticket" } },
      {},
      { kind: "logIn", signUp: { kind: "signUp", offer: "ticket" } },
    ],
    [{ ...OPEN, signedIn: false, signUp: { offer: "unread" } }, {}, { kind: "logIn" }],
    // An interrupted sign-up's own passkey goes on, over a remembered account's Log in.
    [
      { ...OPEN, signedIn: false, signUp: { offer: "resume", credentialId: "new" } },
      {},
      { kind: "resume", credentialId: "new" },
    ],
    [
      { ...OPEN, signedIn: false, signUp: { offer: "resume", credentialId: "new" } },
      { rememberedKey: "new" },
      { kind: "logIn" },
    ],
    [
      { ...OPEN, signedIn: false, signUp: { offer: "resume", credentialId: "new" } },
      { remembered: false },
      { kind: "resume", credentialId: "new" },
    ],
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

test("follows the account's own claim of a sign-up's paylink, and shows what the account got", () => {
  const received = dai("24290000000000000000")
  const landed: LinkClaim = {
    ...OPEN,
    status: "claimed",
    claim: { state: "claimed", txHash: "0x1", auto: true, received },
    registering: "quiet-otter",
  }
  const cases: [LinkClaim, Partial<ClaimContext>, object][] = [
    [{ ...OPEN, claim: { state: "running", auto: true } }, {}, { kind: "autoClaiming" }],
    // Wallet carries no payment of it, so the sheet says it runs until it lands.
    [
      { ...OPEN, claim: { state: "sent", auto: true } },
      { payment: PROVING },
      { kind: "autoClaiming" },
    ],
    [landed, {}, { kind: "claimed", received, registering: "quiet-otter" }],
    // A sheet shown again once the claim's run is gone still says the @tag registers.
    [
      { ...OPEN, status: "claimed", registering: "quiet-otter" },
      {},
      { kind: "claimed", registering: "quiet-otter" },
    ],
    [
      { ...OPEN, claim: { state: "failed", failure: FAILURE, auto: true } },
      {},
      { kind: "failed", failure: FAILURE },
    ],
  ]
  for (const [view, over, step] of cases)
    assert.deepEqual(claimStep(view, { ...context, ...over }), step)
})
