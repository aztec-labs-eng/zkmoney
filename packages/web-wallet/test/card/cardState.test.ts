import { describe, expect, it } from "vitest"
import type { CardView, TransactionView } from "../../src/card/cardApi"
import { screenState, signedAmount, type CardSnapshot } from "../../src/card/cardState"
import { formatUsd, parseUsd } from "../../src/card/money"

const card = (patch: Partial<CardView> = {}): CardView => ({
  id: "c1",
  status: "active",
  last4: "4821",
  userLocked: false,
  registered: true,
  vault: "0xv",
  cardHash: "0xh",
  issuedAt: 10,
  ...patch,
})
const base = (patch: Partial<CardSnapshot> = {}): CardSnapshot => ({
  registered: true,
  application: { status: "approved" },
  cards: [card()],
  vault: {
    vault: "0xv",
    deposits: "450000000000000000000",
    finalDeposits: "450000000000000000000",
    available: "412600000000000000000",
    cardCredit: "0",
    shortfall: "0",
    pending: "37400000000000000000",
    caps: { perTxn: "1", perDay: "2" },
    withdrawBlockers: [],
  },
  transactions: [],
  withdrawals: [],
  pending: [],
  now: 1_000,
  ...patch,
})

describe("card tab state", () => {
  it("asks an unregistered account to apply", () => {
    expect(screenState(base({ registered: false, application: { status: "none" } })).kind).toBe("apply")
  })

  it.each([
    ["pending", "pending"],
    ["denied", "denied"],
  ] as const)("shows the %s application", (status, kind) => {
    expect(screenState(base({ application: { status } })).kind).toBe(kind)
  })

  it("carries the provider's reason on a denied application", () => {
    expect(screenState(base({ application: { status: "denied", reason: "Age" } }))).toEqual({
      kind: "denied",
      reason: "Age",
    })
  })

  it("walks the setup steps in order: create card, register card, add funds", () => {
    expect(screenState(base({ cards: [] }))).toEqual({ kind: "setup", step: "create-card" })
    expect(screenState(base({ cards: [card({ registered: false })] }))).toEqual({
      kind: "setup",
      step: "register-card",
      cardId: "c1",
    })
    const empty = base()
    empty.vault = { ...empty.vault!, deposits: "0", finalDeposits: "0" }
    expect(screenState(empty)).toEqual({ kind: "setup", step: "add-funds", cardId: "c1" })
  })

  it("shows the newest card that is not cancelled", () => {
    const s = screenState(
      base({ cards: [card({ id: "old", status: "cancelled", issuedAt: 99 }), card({ id: "mid", issuedAt: 5 }), card({ id: "new", issuedAt: 20 })] }),
    )
    expect(s.kind === "card" && s.card.id).toBe("new")
  })

  it("shows the card screen with its balance, held amount and lock state", () => {
    const s = screenState(base({ cards: [card({ userLocked: true })] }))
    if (s.kind !== "card") throw new Error("expected the card screen")
    expect(s.locked).toBe(true)
    expect(formatUsd(s.available)).toBe("412.60")
    expect(formatUsd(s.held)).toBe("37.40")
    expect(formatUsd(s.vaultTotal)).toBe("450.00")
  })

  it("counts a provider lock as locked", () => {
    const s = screenState(base({ cards: [card({ status: "locked" })] }))
    expect(s.kind === "card" && s.locked).toBe(true)
  })

  it("shows a waiting withdrawal only while it is reserved", () => {
    const waiting = screenState(base({ withdrawals: [{ id: "w", requestId: "r", amount: "50", status: "reserved" }] }))
    expect(waiting.kind === "card" && waiting.waitingWithdrawal).toEqual({ amount: 50n, status: "reserved" })
    const done = screenState(base({ withdrawals: [{ id: "w", requestId: "r", amount: "50", status: "executed" }] }))
    expect(done.kind === "card" && done.waitingWithdrawal).toBeUndefined()
  })

  it("marks an independent exit ready only after its payout time", () => {
    const pending = [{ kind: "exit" as const, effectiveAt: 2_000, amount: 7n, exitIndex: 0 }]
    const early = screenState(base({ pending, now: 1_999 }))
    const late = screenState(base({ pending, now: 2_000 }))
    expect(early.kind === "card" && early.exit).toMatchObject({ ready: false, payoutAt: 2_000, exitIndex: 0 })
    expect(late.kind === "card" && late.exit?.ready).toBe(true)
  })

  it("lists direct changes as pending, apart from exits", () => {
    const s = screenState(base({ pending: [{ kind: "caps", effectiveAt: 9_999 }, { kind: "exit", effectiveAt: 5, exitIndex: 0 }] }))
    expect(s.kind === "card" && s.pendingChanges).toEqual([{ kind: "caps", effectiveAt: 9_999 }])
  })

  it("signs purchases negative and refunds positive", () => {
    const t = (kind: TransactionView["kind"]): TransactionView => ({
      id: "t", merchant: "m", amount: "5", kind, status: "settled", at: 1, cardLast4: "4821",
    })
    expect(signedAmount(t("purchase"))).toBe(-5n)
    expect(signedAmount(t("refund"))).toBe(5n)
    expect(signedAmount(t("chargeback"))).toBe(5n)
  })
})

describe("card amounts", () => {
  it("formats base units to dollars and cents, rounded down", () => {
    expect(formatUsd(1_284_500_000_000_000_000_000n)).toBe("1,284.50")
    expect(formatUsd(10n ** 16n - 1n)).toBe("0.00")
    expect(formatUsd(-(37_400_000_000_000_000_000n))).toBe("-37.40")
  })

  it("parses typed amounts and refuses bad ones", () => {
    expect(parseUsd("50")).toBe(50n * 10n ** 18n)
    expect(parseUsd("0.5")).toBe(5n * 10n ** 17n)
    for (const bad of ["", "0", "0.00", "-1", "1.234", "abc", "1e3"]) expect(parseUsd(bad)).toBeUndefined()
  })
})
