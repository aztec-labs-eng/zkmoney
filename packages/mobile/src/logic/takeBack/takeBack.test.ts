import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { rowTime } from "../time/time.ts"
import { copy } from "./takeBack.copy.ts"
import {
  afterTakeBack,
  confirmView,
  DETAIL,
  takeBackDetail,
  type TakeBack,
  type TakeBackStep,
} from "./takeBack.ts"

const NOW = Date.parse("2026-11-19T15:00:00Z")
const MADE = Date.parse("2026-11-18T09:30:00Z")
const DAY = 86_400

const link = (over: Partial<Extract<ActivityItem, { kind: "paylink" }>> = {}): ActivityItem => ({
  id: "p1",
  ts: MADE,
  direction: "out",
  pending: false,
  amount: { atomic: "25000000", decimals: 6 },
  kind: "paylink",
  state: "success",
  created: true,
  title: "Paylink",
  label: "Unclaimed",
  claimableUntil: MADE / 1000 + 30 * DAY,
  refundableUntil: MADE / 1000 + 30 * DAY,
  ...over,
})

const working = (action: TakeBack, label = "Unclaimed") =>
  ({ name: "working", action, label } as const)

test("a link offers the take-back the page names, and nothing until the page names one", () => {
  assert.equal(takeBackDetail(link({ recovery: "cancel" }), DETAIL).offer, "cancel")
  assert.equal(
    takeBackDetail(link({ recovery: "reclaim", label: "Expired" }), DETAIL).offer,
    "reclaim",
  )
  assert.equal(takeBackDetail(link(), DETAIL).offer, undefined)
  // A link the account claimed is someone else's to take back.
  assert.equal(
    takeBackDetail(link({ created: false, recovery: "cancel" }), DETAIL).offer,
    undefined,
  )
})

test("a sent take-back reads as on its way, with nothing to offer or share, until the page moves the badge", () => {
  const sent = afterTakeBack(working("cancel"), { ok: true, value: { txHash: "0x1" } })
  const before = takeBackDetail(link({ recovery: "cancel" }), sent)
  assert.deepEqual(before, {
    status: { label: copy.status.cancel, tone: "pending" },
    note: { words: copy.sent },
    sending: true,
  })
  const moved = takeBackDetail(link({ label: "Cancelling" }), sent)
  assert.deepEqual(moved, { sending: false })
  const reclaimed = afterTakeBack(working("reclaim", "Expired"), {
    ok: true,
    value: { txHash: "0x2" },
  })
  assert.equal(
    takeBackDetail(link({ label: "Expired", recovery: "reclaim" }), reclaimed).status?.label,
    copy.status.reclaim,
  )
})

test("a dismissed passkey goes back to the confirm step without a word", () => {
  const next = afterTakeBack(working("cancel"), { ok: false, failure: { code: "aborted" } })
  assert.deepEqual(next, { name: "confirm" })
})

test("any other failure stays on the confirm step, for the app's failure words", () => {
  const failure: EngineFailure = { code: "tx.failed", detail: "reverted" }
  assert.deepEqual(afterTakeBack(working("reclaim"), { ok: false, failure }), {
    name: "confirm",
    failure,
  })
})

const refusalCases: [code: string, action: TakeBack, words: string][] = [
  ["paylink.claimed", "cancel", copy.refused.claimed],
  ["paylink.claimed", "reclaim", copy.refused.claimed],
  ["paylink.windowClosed", "cancel", copy.refused.windowClosed.cancel],
  ["paylink.windowClosed", "reclaim", copy.refused.windowClosed.reclaim],
]

for (const [code, action, words] of refusalCases) {
  test(`a ${code} refusal of a ${action} returns to the link with its own words`, () => {
    const failure = { code }
    const step = afterTakeBack(working(action), { ok: false, failure })
    assert.deepEqual(step, {
      name: "detail",
      tried: { action, label: "Unclaimed", sent: false },
      refusal: { failure, words },
    })
    // The refused take-back is not offered again while the link reads as it did.
    const still = takeBackDetail(link({ recovery: action }), step)
    assert.deepEqual(still, { note: { words, failure }, sending: false })
  })
}

test("once the page reads the link again, the sheet offers what it now names, under the refusal", () => {
  const step: TakeBackStep = afterTakeBack(working("cancel"), {
    ok: false,
    failure: { code: "paylink.windowClosed" },
  })
  const expired = takeBackDetail(link({ label: "Expired", recovery: "reclaim" }), step)
  assert.equal(expired.offer, "reclaim")
  assert.equal(expired.note?.words, copy.refused.windowClosed.cancel)
})

test("the confirm step names the amount, the link's date and the window the take-back uses", () => {
  const item = link({ recovery: "cancel", refundableUntil: MADE / 1000 + 2 * DAY })
  assert.deepEqual(confirmView(item, "cancel", NOW), {
    title: copy.action.cancel,
    explainer: copy.explainer.cancel,
    rows: [
      [copy.row.amount, "$25.00"],
      [copy.row.created, rowTime(MADE, NOW)],
      [copy.row.window.cancel, rowTime(MADE + 2 * DAY * 1000, NOW)],
    ],
    cta: copy.action.cancel,
  })
  const reclaim = confirmView(link({ recovery: "reclaim" }), "reclaim", NOW)
  assert.deepEqual(reclaim.rows[2], [copy.row.window.reclaim, rowTime(MADE + 30 * DAY * 1000, NOW)])
  // A link that records no window shows none.
  const bare = confirmView(link({ refundableUntil: undefined }), "cancel", NOW)
  assert.equal(bare.rows.length, 2)
})
