import { describe, expect, it } from "vitest"
import type { CardSnapshot, CardSummary } from "@obsidion/sdk/card"
import copy from "../../src/card/card.copy"
import { fmt } from "../../src/fmt"
import { cardActionTransition } from "../../src/card/cardAction"
import { formatCents, parseDollars, splitCents, untilLabel } from "../../src/card/cardFormat"
import {
  capsView,
  declineWords,
  errorWords,
  exitView,
  heroOf,
  holdLines,
  lockedByOther,
  setupSteps,
  signedAmount,
  stageOf,
} from "../../src/card/cardSelectors"

const card = {
  cardId: "c1",
  status: "active" as const,
  last4: "4821",
  userLocked: false,
  providerLocked: false,
  systemLocked: false,
  vault: null as string | null,
  replacedBy: null,
}
const snapshot = (over: Partial<CardSnapshot>): CardSnapshot => ({
  application: undefined,
  cards: [],
  card: undefined,
  summary: undefined,
  transactions: [],
  ...over,
})
const summary: CardSummary = {
  availableFunds: 41260n,
  totalSpendable: 40000n,
  pendingPurchases: 3740n,
  cardCredit: 1200n,
  shortfall: 0n,
  balance: 45000n,
  holds: [{ reason: "open_purchase", amount: 3740n }],
  pendingDeposits: [],
  caps: {
    perTx: 50000n,
    perDay: 100000n,
    pending: { perTx: 20000n, perDay: 40000n, appliesAt: 1000 + 7200 },
  },
}

describe("card stage", () => {
  it("follows the application, the card and its vault", () => {
    expect(stageOf(snapshot({}))).toBe("get")
    expect(stageOf(snapshot({ application: { status: "pending", applicationId: "a" } }))).toBe(
      "pending",
    )
    expect(stageOf(snapshot({ application: { status: "declined", applicationId: "a" } }))).toBe(
      "declined",
    )
    expect(stageOf(snapshot({ application: { status: "approved", applicationId: "a" } }))).toBe(
      "setup",
    )
    expect(stageOf(snapshot({ card }))).toBe("setup")
    expect(stageOf(snapshot({ card: { ...card, vault: "0x1" } }))).toBe("card")
  })

  it("marks each setup step", () => {
    const states = (s: CardSnapshot) => setupSteps(s).map((step) => step.state)
    expect(states(snapshot({ application: { status: "approved", applicationId: "a" } }))).toEqual([
      "done",
      "current",
      "todo",
      "todo",
    ])
    expect(states(snapshot({ card }))).toEqual(["done", "done", "current", "todo"])
    expect(states(snapshot({ card: { ...card, vault: "0x1" } }))).toEqual([
      "done",
      "done",
      "done",
      "current",
    ])
  })
})

describe("card figures", () => {
  it("formats cents with no float", () => {
    expect(formatCents(123456n)).toBe("$1,234.56")
    expect(formatCents(5n)).toBe("$0.05")
    expect(formatCents(-4100n)).toBe("-$41.00")
    expect(splitCents(41260n)).toEqual({ whole: "$412", fraction: ".60" })
    expect(parseDollars("12.5")).toBe(1250n)
    expect(parseDollars("12.555")).toBeUndefined()
    expect(parseDollars("")).toBeUndefined()
  })

  it("labels the time left from the clock it is given", () => {
    expect(untilLabel(1000, 1000)).toBe(copy.time.now)
    expect(untilLabel(1000 + 600, 1000)).toBe(fmt(copy.time.minutes, { n: 10 }))
    expect(untilLabel(1000 + 7200, 1000)).toBe(fmt(copy.time.hours, { n: 2 }))
    expect(untilLabel(1000 + 172800, 1000)).toBe(fmt(copy.time.days, { n: 2 }))
  })

  it("splits the hero into available, held and total", () => {
    expect(heroOf(summary)).toEqual({ available: 41260n, held: 3740n, total: 45000n })
  })

  it("words each hold and each decline reason", () => {
    expect(holdLines(summary)).toEqual([{ reason: copy.holds.open_purchase, amount: "$37.40" }])
    expect(declineWords({ declineReason: "cap_per_tx" })).toBe(copy.decline.cap_per_tx)
    expect(declineWords({})).toBeUndefined()
  })

  it("shows a refund as a credit and a purchase as a debit", () => {
    expect(signedAmount({ status: "refunded", amount: 1200n })).toBe("+$12.00")
    expect(signedAmount({ status: "settled", amount: 6499n })).toBe("-$64.99")
  })
})

describe("caps, exit and locks", () => {
  it("shows a caps change as pending until it applies", () => {
    expect(capsView(summary, 1000).pending).toMatchObject({
      perTx: 20000n,
      when: fmt(copy.time.hours, { n: 2 }),
    })
    expect(capsView(summary, 1000 + 7200).pending).toBeUndefined()
  })

  it("shows the exit as waiting, then ready", () => {
    const withExit = { ...summary, exit: { amount: 9000n, payoutAt: 5000 } }
    expect(exitView(summary, 100)).toEqual({ phase: "none" })
    expect(exitView(withExit, 100)).toMatchObject({ phase: "waiting", amount: 9000n })
    expect(exitView(withExit, 5000)).toEqual({ phase: "ready", amount: 9000n })
  })

  it("blocks the unlock for a provider block and for a pending exit", () => {
    expect(lockedByOther(card, summary)).toBeUndefined()
    expect(lockedByOther({ ...card, providerLocked: true }, summary)).toBe(copy.card.providerLocked)
    expect(lockedByOther(card, { ...summary, exit: { amount: 1n, payoutAt: 1 } })).toBe(
      copy.card.exitLocked,
    )
  })

  it("words a Card System refusal", () => {
    expect(errorWords({ code: "exceeds_withdrawable" })).toBe(copy.errors.exceeds_withdrawable)
    expect(errorWords({ code: "expired" })).toBe(copy.errors.expired)
    expect(errorWords(new Error("x"))).toBe(copy.errors.generic)
  })
})

describe("card action transition", () => {
  it("runs one action at a time and ends in done or failed", () => {
    let state = cardActionTransition({ status: "idle" }, { type: "start", name: "fund" })
    expect(state).toEqual({ status: "working", name: "fund" })
    expect(cardActionTransition(state, { type: "start", name: "withdraw" })).toBe(state)
    state = cardActionTransition(state, { type: "step", step: "send" })
    expect(state).toEqual({ status: "working", name: "fund", step: "send" })
    expect(cardActionTransition(state, { type: "finish" })).toEqual({
      status: "done",
      name: "fund",
    })
    const error = new Error("no")
    expect(cardActionTransition(state, { type: "fail", error })).toEqual({
      status: "failed",
      name: "fund",
      error,
    })
    expect(cardActionTransition({ status: "idle" }, { type: "finish" })).toEqual({ status: "idle" })
  })
})
