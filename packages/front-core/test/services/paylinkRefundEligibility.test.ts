import { describe, it, expect } from "vitest"
import {
  paylinkRefundEligibility,
  paylinkHasEscrowValue,
} from "../../src/core/services/paylink/refundParamsFromRow"
import type { PaylinkTransaction } from "../../src/types"

// A complete, refundable PAY row: PAY action, unclaimed/unrefunded, with the
// link-borne `paylink`, the creator-only `taggingSecret`, and both window
// timestamps. Window is [1000, 2000].
const baseRow = (overrides: Partial<PaylinkTransaction> = {}): PaylinkTransaction =>
  ({
    action: "Pay To Email",
    emailPaymentAction: "Pay To Email",
    flavor: "direct",
    timestamp: Date.now(),
    status: "success",
    txHash: "0xrow",
    paylink: "https://x/#frag",
    taggingSecret: "0xtag",
    fromClaimable: 1000,
    untilClaimable: 2000,
    ...overrides,
  } as PaylinkTransaction)

describe("paylinkRefundEligibility", () => {
  it("eligible when expired (after the window closes)", () => {
    expect(paylinkRefundEligibility(baseRow(), 3000)).toEqual({ eligible: true })
  })

  it("eligible when before the grace window opens", () => {
    expect(paylinkRefundEligibility(baseRow(), 500)).toEqual({ eligible: true })
  })

  it("not eligible within the claim window", () => {
    expect(paylinkRefundEligibility(baseRow(), 1500)).toEqual({
      eligible: false,
      reason: "within-window",
    })
  })

  it("not eligible at the window boundaries (inclusive)", () => {
    expect(paylinkRefundEligibility(baseRow(), 1000)).toEqual({
      eligible: false,
      reason: "within-window",
    })
    expect(paylinkRefundEligibility(baseRow(), 2000)).toEqual({
      eligible: false,
      reason: "within-window",
    })
  })

  it("not eligible when refunded", () => {
    expect(paylinkRefundEligibility(baseRow({ isRefunded: true }), 3000)).toEqual({
      eligible: false,
      reason: "refunded",
    })
  })

  it("not eligible when claimed", () => {
    expect(paylinkRefundEligibility(baseRow({ isClaimed: true }), 3000)).toEqual({
      eligible: false,
      reason: "claimed",
    })
  })

  it("refunded takes priority over claimed", () => {
    expect(paylinkRefundEligibility(baseRow({ isRefunded: true, isClaimed: true }), 3000)).toEqual({
      eligible: false,
      reason: "refunded",
    })
  })

  it("not eligible when migrated", () => {
    expect(paylinkRefundEligibility(baseRow({ isMigrated: true }), 3000)).toEqual({
      eligible: false,
      reason: "migrated",
    })
  })

  it("claimed takes priority over migrated", () => {
    expect(paylinkRefundEligibility(baseRow({ isClaimed: true, isMigrated: true }), 3000)).toEqual({
      eligible: false,
      reason: "claimed",
    })
  })

  it("not eligible for a non-PAY row (CLAIM_BACK)", () => {
    expect(
      paylinkRefundEligibility(
        baseRow({ emailPaymentAction: "Claim Back" as PaylinkTransaction["emailPaymentAction"] }),
        3000,
      ),
    ).toEqual({ eligible: false, reason: "unavailable" })
  })

  it("not eligible for a non-PAY row (REFUNDED)", () => {
    expect(
      paylinkRefundEligibility(
        baseRow({ emailPaymentAction: "Refunded" as PaylinkTransaction["emailPaymentAction"] }),
        3000,
      ),
    ).toEqual({ eligible: false, reason: "unavailable" })
  })

  it("not eligible for a legacy row missing paylink", () => {
    expect(paylinkRefundEligibility(baseRow({ paylink: undefined }), 3000)).toEqual({
      eligible: false,
      reason: "unavailable",
    })
  })

  it("not eligible for a legacy row missing taggingSecret", () => {
    expect(paylinkRefundEligibility(baseRow({ taggingSecret: undefined }), 3000)).toEqual({
      eligible: false,
      reason: "unavailable",
    })
  })

  it("not eligible for a legacy row missing the timestamps", () => {
    expect(
      paylinkRefundEligibility(
        baseRow({ fromClaimable: undefined, untilClaimable: undefined }),
        3000,
      ),
    ).toEqual({ eligible: false, reason: "unavailable" })
  })
})

describe("paylinkHasEscrowValue", () => {
  it("true when refund-eligible (expired)", () => {
    expect(paylinkHasEscrowValue(baseRow(), 3000)).toBe(true)
  })

  it("true while within the claim window (escrow held, not yet actionable)", () => {
    expect(paylinkHasEscrowValue(baseRow(), 1500)).toBe(true)
  })

  it("false once claimed or refunded", () => {
    expect(paylinkHasEscrowValue(baseRow({ isClaimed: true }), 1500)).toBe(false)
    expect(paylinkHasEscrowValue(baseRow({ isRefunded: true }), 1500)).toBe(false)
  })

  it("false when the row lacks refund material", () => {
    expect(paylinkHasEscrowValue(baseRow({ taggingSecret: undefined }), 1500)).toBe(false)
  })
})
