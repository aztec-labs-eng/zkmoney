import { describe, expect, it } from "vitest"
import copy from "../../src/card/card.copy"
import {
  CENT,
  capsOfPeriods,
  capsView,
  cardStatusView,
  declineWords,
  duration,
  exitView,
  heldRows,
  historyRows,
  parseUsd,
  usd,
} from "../../src/card/cardView"

const FIVE_HOURS = `5${copy.duration.hours} 1${copy.duration.minutes}`
const FORTY_TWO_DAYS = `42${copy.duration.days} 0${copy.duration.hours}`
const THREE_HOURS = `3${copy.duration.hours} 2${copy.duration.minutes}`

describe("amounts", () => {
  it("shows token units as dollars rounded half up to the cent", () => {
    expect(usd(0n)).toBe("$0.00")
    expect(usd(1234n * CENT)).toBe("$12.34")
    expect(usd(CENT / 2n)).toBe("$0.01")
    expect(usd(-5n * CENT)).toBe("-$0.05")
  })

  it("parses a typed dollar amount to token units", () => {
    // Fails if a typed amount is off by a decimal: the user would fund or withdraw 10x or 100x too much.
    expect(parseUsd("12")).toBe(1200n * CENT)
    expect(parseUsd("12.5")).toBe(1250n * CENT)
    expect(parseUsd("0.01")).toBe(CENT)
  })

  it("refuses zero, signs, extra decimals and separators", () => {
    for (const text of ["", "0", "0.00", "-1", "1.234", "1,000", "1e3", "abc", "$5"]) {
      expect(parseUsd(text), text).toBeUndefined()
    }
  })
})

describe("declines", () => {
  it("says each decline reason in plain words", () => {
    for (const reason of Object.keys(copy.history.declines)) {
      expect(declineWords(reason)).toBe((copy.history.declines as Record<string, string>)[reason])
    }
  })

  it("says something for an unknown or missing reason", () => {
    expect(declineWords("new_reason")).toBe(copy.history.declineOther)
    expect(declineWords(undefined)).toBe(copy.history.declineOther)
  })
})

describe("caps", () => {
  const caps = { perTxn: 100n * 100n * CENT, perDay: 500n * 100n * CENT }

  it("shows a change as pending until its time passes", () => {
    // Fails if a cap that has not applied is shown as the one in force.
    const pending = { perTxn: 200n * 100n * CENT, perDay: 900n * 100n * CENT, appliesAt: 10_000 }
    const view = capsView({ ...caps, pending }, 10_000 - 3_600 * 5 - 60)
    expect(view.perTxn).toBe("$100.00")
    expect(view.pending).toEqual({
      perTxn: "$200.00",
      perDay: "$900.00",
      left: FIVE_HOURS,
    })
  })

  it("shows the new caps in force once their time has passed", () => {
    const pending = { perTxn: 200n * 100n * CENT, perDay: 900n * 100n * CENT, appliesAt: 10_000 }
    const view = capsView({ ...caps, pending }, 10_000)
    expect(view.perTxn).toBe("$200.00")
    expect(view.pending).toBeUndefined()
  })
})

describe("caps periods", () => {
  const NEVER = 0xffffffffffffffffn
  it("reads the caps in force and the next period from the Vault's notes", () => {
    const periods = [
      { txnCap: 1n * CENT, dayCap: 5n * CENT, from: 0n, until: 100n },
      { txnCap: 2n * CENT, dayCap: 9n * CENT, from: 100n, until: NEVER },
    ]
    expect(capsOfPeriods(periods, 50)).toEqual({
      perTxn: 1n * CENT,
      perDay: 5n * CENT,
      pending: { perTxn: 2n * CENT, perDay: 9n * CENT, appliesAt: 100 },
    })
    expect(capsOfPeriods(periods, 100)).toEqual({ perTxn: 2n * CENT, perDay: 9n * CENT })
  })

  it("has no caps when no period holds the time", () => {
    expect(capsOfPeriods([], 5)).toBeUndefined()
  })
})

describe("independent withdrawal", () => {
  it("shows none, waiting and ready", () => {
    expect(exitView({ amount: 0n, at: 0n }, 100)).toEqual({ state: "none" })
    expect(exitView({ amount: 5n * 100n * CENT, at: 200n }, 100)).toEqual({
      state: "waiting",
      amount: "$5.00",
      left: "2m",
    })
    expect(exitView({ amount: 5n * 100n * CENT, at: 100n }, 100)).toMatchObject({ state: "ready" })
  })

  it("writes a wait in days, hours and minutes", () => {
    expect(duration(42 * 86_400)).toBe(FORTY_TWO_DAYS)
    expect(duration(3 * 3_600 + 61)).toBe(THREE_HOURS)
    expect(duration(0)).toBe(copy.duration.now)
  })
})

describe("card status", () => {
  it("lets the user lock an active card and unlock a card the user locked, not a frozen one", () => {
    expect(
      cardStatusView({ status: "active", userLocked: false, registered: true }).canToggleLock,
    ).toBe(true)
    expect(
      cardStatusView({ status: "locked", userLocked: true, registered: true }).canToggleLock,
    ).toBe(true)
    expect(
      cardStatusView({ status: "frozen", userLocked: false, registered: true }).canToggleLock,
    ).toBe(false)
    expect(
      cardStatusView({ status: "cancelled", userLocked: false, registered: true }).canToggleLock,
    ).toBe(false)
  })

  it("flags a card that is not on the Vault", () => {
    expect(
      cardStatusView({ status: "active", userLocked: false, registered: false }).needsVault,
    ).toBe(true)
  })
})

describe("history and held funds", () => {
  it("orders newest first, shows credits with a plus and a decline with its reason", () => {
    const rows = historyRows([
      { id: "a", merchant: "Cafe", amount: String(500n * CENT), status: "settled", at: 1 },
      { id: "b", merchant: "Shop", amount: String(-300n * CENT), status: "refunded", at: 3 },
      {
        id: "c",
        merchant: "Bar",
        amount: String(100n * CENT),
        status: "declined",
        declineReason: "cap_day",
        at: 2,
      },
    ])
    expect(rows.map((r) => r.id)).toEqual(["b", "c", "a"])
    expect(rows[0]?.amount).toBe("+$3.00")
    expect(rows[1]?.reason).toBe(copy.history.declines.cap_day)
    expect(rows[2]?.reason).toBeUndefined()
  })

  it("lists only the reasons that hold funds, in words", () => {
    const rows = heldRows([
      { reason: "open_authorizations", amount: String(250n * CENT) },
      { reason: "pending_exit", amount: "0" },
    ])
    expect(rows).toEqual([
      {
        reason: "open_authorizations",
        words: copy.withdraw.held.open_authorizations,
        amount: "$2.50",
      },
    ])
  })
})
