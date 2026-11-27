/** What the visitor page offers from its reads, the one place its ticket and voucher rules live. */
import { describe, expect, it } from "vitest"
import type { GoldenTicketOffer, QueryState } from "@obsidion/front-core/headless"
import { visitorChoice, type VisitorReads } from "../../src/paylink/visitorChoice"

const TICKET: GoldenTicketOffer = { threshold: "1", schedule: { fee: "5", minDeposit: "0" } }
const failed: QueryState<number> = {
  status: "failed",
  error: new Error("timed out"),
  refreshing: false,
}
const reads = (over: Partial<VisitorReads>): VisitorReads => ({
  offered: TICKET,
  spent: false,
  voucher: { status: "ready", value: 1, refreshing: false },
  unclaimed: true,
  amount: "25",
  withdrawal: undefined,
  cashOut: false,
  resumable: false,
  ...over,
})

describe("visitorChoice", () => {
  it("offers no ticket this browser already saw refused as spent", () => {
    expect(visitorChoice(reads({})).offer).toBe(TICKET)
    expect(visitorChoice(reads({ spent: true })).offer).toBeNull()
    expect(visitorChoice(reads({ offered: undefined, spent: true })).offer).toBeUndefined()
  })

  it("reads no voucher for a link that can no longer be claimed, and so no failure", () => {
    expect(visitorChoice(reads({ voucher: failed }))).toMatchObject({ failed: true, known: false })
    expect(visitorChoice(reads({ voucher: failed, unclaimed: false }))).toMatchObject({
      failed: false,
      known: true,
      canCashOut: false,
    })
  })
})
