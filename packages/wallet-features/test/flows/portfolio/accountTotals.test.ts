// @vitest-environment node
/** The whole account's figures: Main, Savings and their total, as Portfolio, Wallet and Savings show them. */
import { describe, expect, it } from "vitest"
import type { BalanceView } from "@obsidion/front-core"
import { selectAccountTotals } from "../../../src/flows/portfolio/accountTotals"

const view = (main: bigint | null, known = true): BalanceView => ({
  main: main === null ? null : { atomic: main },
  readThisSession: true,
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
      total: undefined,
    },
  ])("totals Main and Savings with funds arriving: $name", ({ main, savings, arriving, total }) => {
    const totals = selectAccountTotals(view(main), { ...input, arriving, savingsValue: savings })
    expect(totals.total).toBe(total)
    expect(totals.main.shown).toBe(main + arriving.main)
  })

  it("is Main alone where no Savings deployment exists", () => {
    const totals = selectAccountTotals(view(7n), {
      ...input,
      savingsAvailable: false,
      savingsValue: undefined,
    })
    expect(totals).toMatchObject({ total: 7n, savings: undefined })
  })

  it.each([
    { name: "priced", investValue: 4n, buying: 0n, invest: 4n, total: 11n },
    { name: "priced, with a buy in flight", investValue: 4n, buying: 3n, invest: 7n, total: 14n },
    { name: "unpriced", investValue: undefined, buying: 3n, invest: undefined, total: undefined },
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
      expect(totals).toMatchObject({ total, invest })
    },
  )

  it("is unknown until Main is known", () => {
    expect(selectAccountTotals(view(7n, false), input).total).toBeUndefined()
  })

  it("is busy while deposits sync, and not once they have", () => {
    expect(selectAccountTotals({ ...view(7n), syncing: true }, input)).toMatchObject({
      syncing: true,
      busy: true,
    })
    expect(selectAccountTotals(view(7n), input)).toMatchObject({ syncing: false, busy: false })
  })

  it("holds both accounts at what the upgrade will land", () => {
    const totals = selectAccountTotals(view(100n), {
      ...input,
      lock: { checked: true, held: true, main: 3n, savings: 4n },
      savingsValue: 50n,
    })
    expect(totals).toMatchObject({ total: 7n, savings: 4n, held: true, savingsHeld: true })
  })
})
