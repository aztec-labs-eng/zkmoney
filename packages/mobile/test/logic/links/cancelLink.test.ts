import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import type { EnginePayment } from "../../../src/logic/payment/payment.ts"
import { cancelStep, outrunCancel } from "../../../src/logic/links/cancelLink.ts"

const NOW = Date.UTC(2026, 11, 1, 12)
const TX = `0x${"ab".repeat(32)}`

/** The account's payment: a cancel unless `over` says otherwise. */
const payment = (over: Partial<EnginePayment> = {}) =>
  ({ kind: "cancelPaylink", amount: "20", step: "proving", since: NOW, ...over } as EnginePayment)

test("Cancel link waits while the last payment holds the next, and not once it landed", () => {
  const send = payment({ kind: "send", step: "sent", txHash: TX, since: NOW - 5_000 })
  assert.deepEqual(cancelStep(undefined, send), { kind: "confirm", waitsForLast: true })
  const landed = { ...send, step: "settled", inBlock: true } as EnginePayment
  assert.deepEqual(cancelStep(undefined, landed), { kind: "confirm", waitsForLast: false })
  assert.deepEqual(cancelStep(undefined, undefined), { kind: "confirm", waitsForLast: false })
})

test("a cancel shows its own steps, never an earlier payment's", () => {
  const asked = { at: NOW }
  const earlier = payment({ kind: "send", step: "sent", txHash: TX, since: NOW - 1 })
  assert.deepEqual(cancelStep(asked, earlier), { kind: "cancelling", beat: "preparing" })
  assert.deepEqual(cancelStep(asked, payment({ step: "passkey" })), {
    kind: "cancelling",
    beat: "passkey",
  })
  // Sending stays on Sending until the page replies, once the node has it.
  const sent = payment({ step: "sent", txHash: TX })
  assert.deepEqual(cancelStep(asked, sent), { kind: "cancelling", beat: "sending" })
})

test("the page's reply says how the cancel ended, and a closed passkey sheet asks again", () => {
  const at = NOW
  const ok = { ok: true as const, value: { txHash: TX } }
  assert.deepEqual(cancelStep({ at, reply: ok }, undefined), { kind: "cancelled" })
  const spent = { code: "unknown", linkCancel: "spent" as const }
  assert.deepEqual(cancelStep({ at, reply: { ok: false, failure: spent } }, undefined), {
    kind: "failed",
    failure: spent,
  })
  const closed = { ok: false as const, failure: { code: "aborted" } }
  assert.deepEqual(cancelStep({ at, reply: closed }, undefined), {
    kind: "confirm",
    waitsForLast: false,
  })
})

test("once the node has the cancel, its Operation says how it ends, whatever the page replied", () => {
  const at = NOW
  const inFlight = { ok: false as const, failure: { code: "unknown", reportId: "r1" } }
  const sent = payment({ step: "sent", txHash: TX })
  assert.deepEqual(cancelStep({ at, reply: inFlight }, sent), {
    kind: "cancelling",
    beat: "sending",
  })
  const landed = payment({ step: "settled", txHash: TX, inBlock: true })
  assert.deepEqual(cancelStep({ at, reply: inFlight }, landed), { kind: "cancelled" })
  // Five minutes with no block: the page still watches it, and the sheet stays on Sending.
  const unseen = payment({ step: "settled", txHash: TX, inBlock: false })
  assert.deepEqual(cancelStep({ at, reply: inFlight }, unseen), {
    kind: "cancelling",
    beat: "sending",
  })
  const dropped = payment({
    step: "failed",
    during: "sent",
    failure: { code: "tx.failed" },
    txHash: TX,
  })
  assert.deepEqual(cancelStep({ at, reply: inFlight }, dropped), {
    kind: "failed",
    failure: { code: "tx.failed" },
  })
  // A reply that says why the cancel moved nothing outranks the Operation's bare code.
  const spent = { ok: false as const, failure: { code: "unknown", linkCancel: "spent" as const } }
  assert.deepEqual(cancelStep({ at, reply: spent }, dropped), {
    kind: "failed",
    failure: spent.failure,
  })
  // A cancel that failed before the node had it moved nothing: the reply says so.
  const early = payment({ step: "failed", during: "proving", failure: { code: "unknown" } })
  assert.deepEqual(cancelStep({ at, reply: inFlight }, early), {
    kind: "failed",
    failure: inFlight.failure,
  })
})

test("a failed cancel turns to Already claimed once a claim or another cancel moved the link's money", () => {
  const link = (label: string): ActivityItem => ({
    id: "l1",
    ts: NOW,
    direction: "out",
    title: "Sent via paylink",
    amount: "-$40.00",
    kind: "paylink",
    created: true,
    state: "success",
    pending: label === "Unclaimed",
    label,
  })
  const failed = { kind: "failed" as const, failure: { code: "tx.failed" } }
  const cases: [label: string, linkCancel: "spent" | undefined][] = [
    ["Unclaimed", undefined],
    ["Cancelling", undefined],
    ["Reclaiming", undefined],
    ["Expired", undefined],
    ["Claimed", "spent"],
    ["Cancelled", "spent"],
    ["Reclaimed", "spent"],
    ["Refunded", "spent"],
  ]
  for (const [label, linkCancel] of cases)
    assert.deepEqual(
      outrunCancel(failed, link(label)),
      linkCancel ? { ...failed, failure: { ...failed.failure, linkCancel } } : failed,
      label,
    )
  // A lost cancel may still land as this sheet's own refund, and a reply's own result stands.
  const lost = { kind: "failed" as const, failure: { code: "wallet.lost" } }
  assert.equal(outrunCancel(lost, link("Cancelled")), lost)
  const late = { kind: "failed" as const, failure: { code: "unknown", linkCancel: "windowClosed" } }
  assert.equal(outrunCancel(late as typeof failed, link("Claimed")), late)
  const cancelled = { kind: "cancelled" as const }
  assert.equal(outrunCancel(cancelled, link("Claimed")), cancelled)
})
