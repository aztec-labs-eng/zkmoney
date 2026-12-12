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
  shortfallOf,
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

describe("history, held funds and shortfall", () => {
  const decision = (id: string, approved: boolean, reason: string, at: number) => ({
    provider_txn_id: id,
    approved,
    reason,
    decided_at: at,
  })

  it("orders newest first, takes an approval's amount and status, and a decline's reason", () => {
    const rows = historyRows({
      approvals: [{ provider_txn_id: "a", amount: String(500n * CENT), status: "settled" }],
      decisions: [
        decision("a", true, "ok", 1),
        decision("c", false, "cap_day", 2),
        decision("b", true, "ok", 3),
      ],
    })
    expect(rows.map((r) => r.id.split("-")[0])).toEqual(["b", "c", "a"])
    expect(rows[0]?.status).toBe(copy.history.status.pending)
    expect(rows[1]?.reason).toBe(copy.history.declines.cap_day)
    expect(rows[2]?.amount).toBe("$5.00")
    expect(rows[2]?.status).toBe(copy.history.approval.settled)
    expect(rows[2]?.reason).toBeUndefined()
  })

  it("shows a payment once when an increment repeats its request", () => {
    const rows = historyRows({
      approvals: [],
      decisions: [decision("a", true, "ok", 1), decision("a", true, "ok", 2)],
    })
    expect(rows).toHaveLength(1)
  })

  it("gives words for each reason that holds funds", () => {
    expect(heldRows(["open_card_payments_need_funds", "new_code"])).toEqual([
      {
        reason: "open_card_payments_need_funds",
        words: copy.withdraw.held.open_card_payments_need_funds,
      },
      { reason: "new_code", words: "new_code" },
    ])
  })

  it("sums what the Vault owes from its transaction notes", () => {
    expect(
      shortfallOf([
        { debitTotal: 10n, clawback: 0n, settled: 4n },
        { debitTotal: 5n, clawback: 1n, settled: 6n },
        { debitTotal: 5n, clawback: 0n, settled: 9n },
      ]),
    ).toBe(6n)
  })
})
