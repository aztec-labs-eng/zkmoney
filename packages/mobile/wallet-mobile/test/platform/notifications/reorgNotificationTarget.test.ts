import { describe, it, expect } from "vitest"

import type { AppNotificationEntry, TokenTransaction } from "@obsidion/front-core"
import { resolveReorgNotificationTarget } from "../../../src/platform/notifications/reorgNotificationTarget"

const NOW = 1_700_000_100_000
const TX = "0xAbC1"

function sendRow(overrides: Partial<TokenTransaction> = {}): TokenTransaction {
  return {
    action: "send",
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
    status: "failed",
    txHash: TX,
    to: "alice",
    ...overrides,
  } as TokenTransaction
}

describe("resolveReorgNotificationTarget", () => {
  const notification = {
    target: { type: "reorg.txDetail", txHash: TX },
  } as AppNotificationEntry

  it("projects the affected row (case-insensitive txHash match)", () => {
    const resolved = resolveReorgNotificationTarget(notification, [sendRow({ txHash: "0xabc1" })])
    expect(resolved?.type).toBe("txDetail")
    if (resolved?.type === "txDetail") {
      expect(resolved.detail.highLevelStatus).toBe("failed")
      expect(resolved.detail.amountFormatted).toBe("5 DAI")
      expect(resolved.detail.counterparty).toBe("alice")
    }
  })

  it("returns null when the row is missing", () => {
    expect(resolveReorgNotificationTarget(notification, [])).toBeNull()
  })

  it("returns null for a non-reorg target", () => {
    const other = { target: { type: "transfer.txDetail", txHash: TX } } as AppNotificationEntry
    expect(resolveReorgNotificationTarget(other, [sendRow()])).toBeNull()
  })
})
