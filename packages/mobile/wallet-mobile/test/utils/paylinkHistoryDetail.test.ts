import { describe, it, expect } from "vitest"
import { paylinkStatusFor, buildPaylinkHistoryDetail } from "@/utils/paylinkHistoryDetail"
import type { PaylinkTransaction } from "@obsidion/front-core"

const row = (overrides: Partial<PaylinkTransaction> = {}): PaylinkTransaction =>
  ({
    action: "Pay To Email",
    emailPaymentAction: "Pay To Email",
    flavor: "direct",
    timestamp: 1_700_000_000_000,
    status: "success",
    txHash: "0xrow",
    paylink: "https://x/#frag",
    fallbackSecret: "0xtag",
    fromClaimable: 1000,
    untilClaimable: 2000,
    ...overrides,
  }) as PaylinkTransaction

describe("paylinkStatusFor", () => {
  it("awaiting claim within/before the window", () => {
    expect(paylinkStatusFor(row(), 1500)).toBe("awaitingClaim")
    expect(paylinkStatusFor(row(), 500)).toBe("awaitingClaim")
  })

  it("expired when unclaimed past untilClaimable", () => {
    expect(paylinkStatusFor(row(), 3000)).toBe("expired")
  })

  it("not expired exactly at untilClaimable (boundary)", () => {
    expect(paylinkStatusFor(row(), 2000)).toBe("awaitingClaim")
  })

  it("claimed wins over expiry", () => {
    expect(paylinkStatusFor(row({ isClaimed: true }), 3000)).toBe("claimed")
  })

  it("refunded wins over claimed (P0 defense-in-depth)", () => {
    expect(paylinkStatusFor(row({ isRefunded: true, isClaimed: true }), 3000)).toBe("refunded")
  })

  it("legacy row missing untilClaimable is never expired", () => {
    expect(paylinkStatusFor(row({ untilClaimable: undefined }), 9_999_999)).toBe("awaitingClaim")
  })

  // a migrated row reads "Migrated" — and never claimed/expired.
  it("migrated wins over expiry", () => {
    expect(paylinkStatusFor(row({ isMigrated: true }), 3000)).toBe("migrated")
  })

  it("refunded and claimed win over migrated (truthful labels survive)", () => {
    expect(paylinkStatusFor(row({ isRefunded: true, isMigrated: true }), 3000)).toBe("refunded")
    expect(paylinkStatusFor(row({ isClaimed: true, isMigrated: true }), 3000)).toBe("claimed")
  })
})

describe("buildPaylinkHistoryDetail", () => {
  it("returns null for a row without a paylink", () => {
    expect(
      buildPaylinkHistoryDetail(row({ paylink: undefined }), "$1", "x", undefined, 3000),
    ).toBeNull()
  })

  it("sets paylinkStatus and the matching expirationStatus label", () => {
    const unclaimed = buildPaylinkHistoryDetail(row(), "$1", "alice", undefined, 1500)
    expect(unclaimed?.paylinkStatus).toBe("awaitingClaim")
    expect(unclaimed?.expirationStatus).toBe("Unclaimed")

    const claimed = buildPaylinkHistoryDetail(
      row({ isClaimed: true }),
      "$1",
      "alice",
      undefined,
      3000,
    )
    expect(claimed?.paylinkStatus).toBe("claimed")
    expect(claimed?.expirationStatus).toBe("Claimed")

    const expired = buildPaylinkHistoryDetail(row(), "$1", "alice", undefined, 3000)
    expect(expired?.paylinkStatus).toBe("expired")
    expect(expired?.expirationStatus).toBe("Expired")
  })

  // a migrated row shows the migrated pill and a disabled refund CTA with its reason.
  it("migrated row: status pill, disabled refund CTA, migrated reason", () => {
    const migrated = buildPaylinkHistoryDetail(
      row({ isMigrated: true }),
      "$1",
      "alice",
      undefined,
      3000,
    )
    expect(migrated?.paylinkStatus).toBe("migrated")
    expect(migrated?.expirationStatus).toBe("Migrated")
    expect(migrated?.refundEligible).toBe(false)
    expect(migrated?.refundLabel).toBeUndefined()
    expect(migrated?.refundDisabledReason).toBe("Migrated to the new network")
  })
})
