// @vitest-environment node
/** The whole account's figures: Main, Savings and their total, as Portfolio, Wallet and Savings show them. */
import { describe, expect, it } from "vitest"
import type { BalanceView } from "@obsidion/front-core"
import {
  selectAccountTotals,
  selectFigure,
  sumFigures,
} from "../../../src/flows/portfolio/accountTotals"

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
  arriving: { main: 0n, savings: 0n },
  upgradesLoaded: true,
  lock: { checked: true, held: false },
  savingsAvailable: true,
  savingsValue: 0n as bigint | undefined,
}

describe("selectFigure", () => {
  it.each([
    ["unknown while unread", undefined, false, true, { state: "unknown", value: undefined }],
    ["unknown at a zero found while syncing", 0n, true, true, { state: "unknown" }],
    ["provisional above zero while syncing", 5n, true, true, { state: "provisional", value: 5n }],
    ["provisional from the cache", 0n, false, false, { state: "provisional", value: 0n }],
    ["final once read after the sync", 0n, false, true, { state: "final", value: 0n }],
  ] as const)("is %s", (_, value, syncing, readThisSession, expected) => {
    expect(selectFigure(value, { syncing, readThisSession })).toMatchObject(expected)
  })
})

describe("sumFigures", () => {
  const final = (value: bigint) => ({ value, state: "final" as const })
  it("is unknown while any part is", () => {
    expect(sumFigures([final(1n), { value: undefined, state: "unknown" }]).state).toBe("unknown")
  })
  it("is provisional while any part is", () => {
    expect(sumFigures([final(1n), { value: 2n, state: "provisional" }])).toEqual({
      value: 3n,
      state: "provisional",
    })
  })
  it("is final once every part is", () => {
    expect(sumFigures([final(1n), final(2n)])).toEqual(final(3n))
  })
})

describe("selectAccountTotals", () => {
  it.each([
    { name: "both known", main: 10n, savings: 5n, arriving: { main: 2n, savings: 1n }, total: 18n },
    {
      name: "Savings unread",
      main: 10n,
      savings: undefined,
      arriving: input.arriving,
      total: undefined,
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
    expect(totals.savings.state).toBe("unknown")
  })

  it.each([
    { name: "priced", investValue: 4n, total: 11n },
    { name: "unpriced", investValue: undefined, total: undefined },
  ])("adds Invest where the account sees an asset: $name", ({ investValue, total }) => {
    const totals = selectAccountTotals(view(7n), { ...input, investAvailable: true, investValue })
    expect(totals.total.value).toBe(total)
    expect(totals.invest.value).toBe(investValue)
  })

  it("is unknown until Main is known", () => {
    expect(selectAccountTotals(view(7n, false), input).total.state).toBe("unknown")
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

  it("shows a zero found while syncing as unknown, and so the total", () => {
    const totals = selectAccountTotals({ ...view(7n), syncing: true }, input)
    expect(totals.savings.state).toBe("unknown")
    expect(totals.total.state).toBe("unknown")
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
