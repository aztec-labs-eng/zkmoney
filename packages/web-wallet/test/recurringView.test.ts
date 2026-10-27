import { describe, expect, it } from "vitest"
import { recurringPeriodRow, type RecurringRequest } from "@obsidion/front-core"
import { periodLabel, recurringSeriesView } from "../src/features/requests/recurring/recurringView"

const START = Date.UTC(2026, 0, 15, 12)

function series(overrides: Partial<RecurringRequest> = {}): RecurringRequest {
  return {
    id: "0x" + "0a".repeat(31),
    direction: "outgoing",
    contactTag: "bob",
    amount: 1500,
    asset: "DAI",
    amountAtomic: "1500",
    tokenDecimals: 0,
    interval: { unit: "month", every: 1 },
    startAt: START,
    count: 3,
    status: "active",
    createdAt: START,
    ...overrides,
  }
}

describe("recurringSeriesView", () => {
  it("lists due periods newest first with paid and unpaid counts", () => {
    const s = series()
    const rows = [0, 1].map((i) => recurringPeriodRow(s, i))
    rows[0] = { ...rows[0], status: "fulfilled", fulfillmentTxHash: "0xabc" }
    const view = recurringSeriesView(s, rows, Date.UTC(2026, 1, 20))
    expect(view.periods.map((p) => [p.index, p.status, p.linkable])).toEqual([
      [1, "pending", true],
      [0, "fulfilled", false],
    ])
    expect(view).toMatchObject({
      amountLabel: "$1,500.00",
      cadence: "Monthly",
      statusLabel: "Active",
      lengthLabel: "3 payments",
      paidCount: 1,
      unpaidCount: 1,
      actions: ["cancelled"],
    })
    expect(view.nextDueLabel).toBeDefined()
  })

  it("offers the payer subscribe or decline, then only decline", () => {
    const offer = series({ direction: "incoming", status: "pending" })
    const view = recurringSeriesView(offer, [], START)
    expect(view.actions).toEqual(["subscribed", "declined"])
    expect(view.statusLabel).toBe("Not subscribed")
    const subscribed = { ...offer, status: "active" as const }
    expect(recurringSeriesView(subscribed, [], START).actions).toEqual(["declined"])
  })

  it("names who stopped a series and offers nothing after", () => {
    const stopped = series({ direction: "incoming", status: "cancelled", stoppedAt: START })
    expect(recurringSeriesView(stopped, [])).toMatchObject({
      statusLabel: "Stopped by @bob",
      actions: [],
    })
    const declined = series({ status: "declined", stoppedAt: START })
    expect(recurringSeriesView(declined, []).statusLabel).toBe("Declined by @bob")
    expect(recurringSeriesView(declined, []).nextDueLabel).toBeUndefined()
  })

  it("reads as ended once the last payment is due", () => {
    const view = recurringSeriesView(series(), [], Date.UTC(2027, 0, 1))
    expect(view.statusLabel).toBe("Ended")
    expect(view.nextDueLabel).toBeUndefined()
  })
})

describe("periodLabel", () => {
  it("names the cadence and the payment's place", () => {
    expect(periodLabel({ seriesId: "0x1", periodIndex: 2 }, series())).toBe(
      "Monthly · payment 3 of 3",
    )
    expect(periodLabel({ seriesId: "0x1", periodIndex: 0 }, series({ count: undefined }))).toBe(
      "Monthly · payment 1",
    )
    expect(periodLabel({}, series())).toBeUndefined()
  })
})
