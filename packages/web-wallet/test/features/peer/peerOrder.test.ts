import { describe, expect, it } from "vitest"
import type { PeerCashOrder } from "@obsidion/front-core"
import { peerOrderUrl, peerOrderView } from "../../../src/features/peer/peerOrder"

const order = (fields: Partial<PeerCashOrder>) =>
  ({
    state: "delivering",
    fills: [],
    totalAmount: 9_773_067n,
    filledAmount: 0n,
    pendingAmount: 0n,
    returnedAmount: 0n,
    ...fields,
  } as PeerCashOrder)

describe("peerOrderView", () => {
  it("counts as unsold what no buyer has taken or is paying for", () => {
    expect(peerOrderView(order({ filledAmount: 7_424_861n })).unsold).toBe(2_348_206n)
    expect(
      peerOrderView(order({ filledAmount: 7_424_861n, pendingAmount: 2_000_000n })).unsold,
    ).toBe(348_206n)
  })

  it("leaves nothing unsold on an order that ended", () => {
    const returned = { state: "returned", filledAmount: 7_424_861n, returnedAmount: 2_348_206n }
    expect(peerOrderView(order(returned as Partial<PeerCashOrder>)).unsold).toBe(0n)
  })

  it("sums what buyers paid per currency", () => {
    const fill = (fiatPaid: number, paidCurrency: string) =>
      ({ fiatPaid, paidCurrency } as PeerCashOrder["fills"][number])
    const { received } = peerOrderView(
      order({ fills: [fill(5.59, "GBP"), fill(1.2, "GBP"), fill(3, "EUR")] }),
    )
    expect(received).toHaveLength(2)
    expect(received[0]).toContain("6.79")
  })
})

describe("peerOrderUrl", () => {
  it("names the escrow and the deposit's number as Peer's site does", () => {
    expect(peerOrderUrl("0x777777779d229cdf3110e9de47943791c26300ef_8872")).toBe(
      "https://app.peer.xyz/deposit/0x777777779d229cdf3110e9de47943791c26300ef/8872",
    )
  })
})
