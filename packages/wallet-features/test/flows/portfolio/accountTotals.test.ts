// @vitest-environment node
/** The whole account's figures: Main, Savings and their total, as Portfolio, Wallet and Savings show them. */
import { describe, expect, it } from "vitest"
import type { BalanceView } from "@obsidion/front-core"
import { selectAccountTotals } from "../../../src/flows/portfolio/accountTotals"
import { selectInvestFigure } from "../../../src/flows/invest/investView"

const view = (main: bigint | null, known = true): BalanceView => ({
  main: main === null ? null : { atomic: main },
  readThisSession: true,
  readTokens: new Set(["0xmain", "0xshares"]),
  known,
  syncing: false,
  progress: null,
  readAt: 1,
  token: null,
  anchor: undefined,
})

const input = {
  arriving: { main: 0n, savings: 0n, invest: 0n },
  upgradesLoaded: true,
  lock: { checked: true, held: false },
  savingsAvailable: true,
  savingsValue: 0n as bigint | undefined,
  savingsTokens: ["0xShares"],
}

describe("selectAccountTotals", () => {
  it.each([
    {
      name: "both known",
      main: 10n,
      savings: 5n,
      arriving: { main: 2n, savings: 1n, invest: 0n },
      total: 18n,
    },
    {
      name: "Savings unread",
      main: 10n,
      savings: undefined,
      arriving: input.arriving,
      total: 10n,
    },
  ])("totals Main and Savings with funds arriving: $name", ({ main, savings, arriving, total }) => {
    const totals = selectAccountTotals(view(main), { ...input, arriving, savingsValue: savings })
    expect(totals.total.value).toBe(total)
    expect(totals.main.value).toBe(main + arriving.main)
  })

  it("is Main alone where no Savings deployment exists", () => {
    const totals = selectAccountTotals(view(7n), {
      ...input,
      savingsAvailable: false,
      savingsValue: undefined,
    })
    expect(totals.total).toEqual({ value: 7n, state: "final" })
  })

  it.each([
    { name: "priced", investValue: 4n, buying: 0n, invest: 4n, total: 11n },
    { name: "priced, with a buy in flight", investValue: 4n, buying: 3n, invest: 7n, total: 14n },
    { name: "unpriced", investValue: undefined, buying: 3n, invest: undefined, total: 7n },
  ])(
    "adds Invest where the account sees an asset: $name",
    ({ investValue, buying, invest, total }) => {
      const arriving = { ...input.arriving, invest: buying }
      const totals = selectAccountTotals(view(7n), {
        ...input,
        arriving,
        investAvailable: true,
        investValue,
      })
      expect(totals.total.value).toBe(total)
      expect(totals.invest.value).toBe(invest)
    },
  )

  it("gives Investments the same figure as the account's Invest, a buy in flight in it", () => {
    const arriving = { ...input.arriving, invest: 3n }
    const totals = selectAccountTotals(view(7n), {
      ...input,
      arriving,
      investAvailable: true,
      investValue: 4n,
      investTokens: ["0xmain"],
    })
    const figure = selectInvestFigure(view(7n), {
      investValue: 4n,
      arriving: 3n,
      investTokens: ["0xmain"],
    })
    expect(figure).toEqual({ value: 7n, state: "final" })
    expect(totals.invest).toEqual(figure)
  })

  it("shimmers with the accounts known while one is unknown", () => {
    expect(selectAccountTotals(view(7n, false), { ...input, savingsValue: 3n }).total).toEqual({
      value: 3n,
      state: "provisional",
    })
  })

  it("is unknown only while every account is", () => {
    expect(
      selectAccountTotals(view(7n, false), { ...input, savingsValue: undefined }).total.state,
    ).toBe("unknown")
  })

  it("shimmers while deposits sync, and is final once they have", () => {
    const syncing = selectAccountTotals(
      { ...view(7n), syncing: true },
      { ...input, savingsValue: 2n },
    )
    expect(syncing.main.state).toBe("provisional")
    expect(syncing.total).toEqual({ value: 9n, state: "provisional" })
    expect(selectAccountTotals(view(7n), input).total.state).toBe("final")
  })

  it("shows a zero found while syncing as unknown, and counts it as zero in the total", () => {
    const totals = selectAccountTotals({ ...view(7n), syncing: true }, input)
    expect(totals.savings.state).toBe("unknown")
    expect(totals.total).toEqual({ value: 7n, state: "provisional" })
  })

  it("leaves the total unknown while the sync has found nothing anywhere", () => {
    const totals = selectAccountTotals({ ...view(null), syncing: true }, input)
    expect(totals.total.state).toBe("unknown")
  })

  it("shimmers Savings while its own read has not landed this session, even with Main read", () => {
    const totals = selectAccountTotals(
      { ...view(7n), readTokens: new Set(["0xmain"]) },
      { ...input, savingsValue: 5n },
    )
    expect(totals.main.state).toBe("final")
    expect(totals.savings).toEqual({ value: 5n, state: "provisional" })
    expect(totals.total).toEqual({ value: 12n, state: "provisional" })
  })

  it("shimmers a cached Main no read from this session confirmed", () => {
    const totals = selectAccountTotals({ ...view(7n), readThisSession: false }, input)
    expect(totals.main).toEqual({ value: 7n, state: "provisional" })
  })

  it("holds both accounts at what the upgrade will land", () => {
    const totals = selectAccountTotals(
      { ...view(100n), readThisSession: false },
      { ...input, lock: { checked: true, held: true, main: 3n, savings: 4n }, savingsValue: 50n },
    )
    expect(totals).toMatchObject({
      total: { value: 7n, state: "final" },
      savings: { value: 4n },
      held: true,
      savingsHeld: true,
    })
  })
})
