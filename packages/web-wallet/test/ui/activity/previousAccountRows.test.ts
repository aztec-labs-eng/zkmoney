/**
 * A rotated wallet's previous account in Activity: a move from it is named, and a deposit held there
 * shows no "+", so the move that forwards it is the one arrival.
 */
import { describe, expect, it } from "vitest"
import type { FeedItem, SIPADepositRecord, TokenTransaction } from "@obsidion/front-core"
import copy from "../../../src/ui/activity/ActivityRow.copy"
import { depositItemAmount, txRowView } from "../../../src/ui/screens/activityView"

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

const deposit = (over: Partial<Extract<FeedItem, { kind: "deposit" }>> = {}) =>
  ({
    kind: "deposit",
    id: "0xd",
    ts: 0,
    direction: "in",
    pending: false,
    record: {
      phase: "claimed",
      amount: "2.75",
      netAmount: ((275n * E18) / 100n).toString(),
      fee: "0",
    } as unknown as SIPADepositRecord,
    intent: "deposit",
    offer: null,
    ...over,
  } as Extract<FeedItem, { kind: "deposit" }>)

describe("previous account rows", () => {
  it("names a transfer from the previous account", () => {
    expect(txRowView(receive()).counterparty).toBe(copy.counterparty.unknownSender)
    expect(txRowView(receive({ fromPrevious: true })).counterparty).toBe(
      copy.counterparty.previousAccount,
    )
  })

  it("drops the deposit's plus while the funds sit at the previous account", () => {
    expect(depositItemAmount(deposit())).toBe("+$2.75")
    expect(depositItemAmount(deposit({ toPrevious: true }))).toBe("$2.75")
  })
})
