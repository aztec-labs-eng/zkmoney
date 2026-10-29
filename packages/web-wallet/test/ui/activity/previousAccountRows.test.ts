/**
 * A rotated wallet's previous account in Activity: a move from it is named and unsigned, since its
 * funds counted when they arrived.
 */
import { describe, expect, it } from "vitest"
import type { FeedItem, TokenTransaction } from "@obsidion/front-core"
import copy from "../../../src/ui/activity/ActivityRow.copy"
import { txRowView } from "../../../src/ui/screens/activityView"

const E18 = 10n ** 18n
const PREVIOUS = `0x${"0d".repeat(32)}`

const receive = (over: Partial<Extract<FeedItem, { kind: "tx" }>> = {}) =>
  ({
    kind: "tx",
    id: "0xm",
    ts: 0,
    direction: "in",
    pending: false,
    tx: {
      id: "0xm",
      action: "receive",
      from: PREVIOUS,
      status: "success",
      timestamp: 0,
      amountAtomic: 2n * E18,
    } as TokenTransaction,
    amount: { atomic: 2n * E18, decimals: 18 },
    ...over,
  } as Extract<FeedItem, { kind: "tx" }>)

describe("previous account rows", () => {
  it("names a transfer from the previous account", () => {
    expect(txRowView(receive()).counterparty).toBe(copy.counterparty.unknownSender)
    expect(txRowView(receive({ fromPrevious: true })).counterparty).toBe(
      copy.counterparty.previousAccount,
    )
  })

  it("shows the move with no plus", () => {
    expect(txRowView(receive()).amount).toBe("+$2.00")
    expect(txRowView(receive({ fromPrevious: true })).amount).toBe("$2.00")
  })
})
