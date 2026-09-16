import { describe, it, expect } from "vitest"

import type { AppNotificationEntry, PaylinkTransaction } from "@obsidion/front-core"
import { resolvePaylinkClaimedTarget } from "../../../src/platform/notifications/paylinkClaimedNotificationTarget"

const NOW = 1_700_000_100_000

function paylinkRow(overrides: Partial<PaylinkTransaction> = {}): PaylinkTransaction {
  return {
    action: "Pay To Email",
    emailPaymentAction: "Pay To Email",
    flavor: "email",
    token: {
      name: "Obsidion DAI",
      symbol: "DAI",
      decimals: 6,
      logo: "x",
      price: 1,
      address: "0xtoken",
      amount: 5,
    },
    timestamp: 1_700_000_000_000,
    status: "success",
    txHash: "0xpay-1",
    to: "alice@x.com",
    paylink: "https://x/#frag",
    fallbackSecret: "0xtag",
    fromClaimable: 1000,
    untilClaimable: 2000,
    isClaimed: true,
    ...overrides,
  } as PaylinkTransaction
}

describe("resolvePaylinkClaimedTarget", () => {
  const notification = {
    target: { type: "paylink.claimed", txHash: "0xpay-1" },
  } as AppNotificationEntry

  it("projects a paylink tx-detail DTO for the matching row", () => {
    const resolved = resolvePaylinkClaimedTarget(notification, [paylinkRow()])
    expect(resolved?.type).toBe("txDetail")
    if (resolved?.type === "txDetail") {
      expect(resolved.detail.kind).toBe("paylink")
      expect(resolved.detail.paylink?.paylinkStatus).toBe("claimed")
    }
  })

  it("returns null when the row's link material was scrubbed", () => {
    expect(
      resolvePaylinkClaimedTarget(notification, [paylinkRow({ paylink: undefined })]),
    ).toBeNull()
  })

  it("returns null for a non-paylink target", () => {
    const other = {
      target: { type: "transfer.txDetail", txHash: "0xpay-1" },
    } as AppNotificationEntry
    expect(resolvePaylinkClaimedTarget(other, [paylinkRow()])).toBeNull()
  })
})
