import type { CardRow, CardTransaction, VaultSummary } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { usdFromCents } from "../../src/format"
import { declineFallback, declines } from "../../src/card/card.copy"
import {
  cardHistory,
  cardState,
  capsView,
  currentCard,
  declineWords,
  exitView,
  homeView,
  pendingDepositLines,
  setupStep,
  splitFigure,
  transactionDetail,
  transactionRow,
  unitsToCents,
  usdUnits,
  withdrawBlocks,
} from "../../src/card/cardView"

const CENT = 10n ** 16n
const LOCAL_AMOUNT = "1,200.00"
const LOCAL_CURRENCY = "MXN"
const FX_FEE = 130n
const NOW = 1_700_000_000

const card = (over: Partial<CardRow> = {}): CardRow => ({
  id: "c1",
  last4: "4821",
  status: "active",
  userLock: false,
  providerLock: "none",
  systemLock: false,
  vault: "0xv",
  cardHash: 1n,
  issuedAt: NOW - 1000,
  activeFrom: NOW - 500,
  retiredFrom: undefined,
  replacedBy: undefined,
  ...over,
})

const summary = (over: Partial<VaultSummary> = {}): VaultSummary => ({
  available: 41_260n * CENT,
  final: 45_000n * CENT,
  backing: 3_740n * CENT,
  owed: 0n,
  buffer: 5_000n * CENT,
  withdrawable: 30_000n * CENT,
  pendingDeposits: [],
  reasons: [],
  caps: { perTxn: 100_000n * CENT, perDay: 500_000n * CENT },
  pendingCaps: undefined,
  shortfall: 0n,
  exit: undefined,
  ...over,
})

const tx = (over: Partial<CardTransaction> = {}): CardTransaction => ({
  id: "t1",
  cardId: "c1",
  at: NOW,
  status: "settled",
  amountCents: 6_499n,
  merchant: "Amazon Mexico",
  category: "5942 · Book stores",
  localAmount: undefined,
  localCurrency: undefined,
  fxFeeCents: undefined,
  declineReason: undefined,
  duringLock: false,
  ...over,
})

describe("units and cents", () => {
  it("drops the part of a vault amount under a cent", () => {
    expect(unitsToCents(5n * CENT + CENT - 1n)).toBe(5n)
    expect(usdUnits(1_234_56n * CENT)).toBe("$1,234.56")
  })

  it("splits a figure into dollars and cents", () => {
    expect(splitFigure("$412.60")).toEqual({ dollars: "$412", cents: ".60" })
  })
})

describe("setup step", () => {
  const ready = { status: "ready" } as const
  const approved = { status: "approved", canCorrect: false } as const
  const vault = [{ address: "0xv" }]

  it("waits for what it needs before it names a step", () => {
    expect(
      setupStep({ auth: ready, application: undefined, vaults: undefined, cards: undefined }),
    ).toBeUndefined()
  })

  it("stops at the auth state when the card cannot be read", () => {
    const base = { application: undefined, vaults: undefined, cards: undefined }
    expect(setupStep({ ...base, auth: { status: "unconfigured" } })).toBe("unavailable")
    expect(setupStep({ ...base, auth: { status: "locked" } })).toBe("locked")
    expect(setupStep({ ...base, auth: { status: "unbound" } })).toBe("unbound")
  })

  it("follows the application, then the vault, the card and its registration", () => {
    const step = (
      application: {
        status: "none" | "pending" | "declined" | "approved" | "issued"
        canCorrect: boolean
      },
      vaults: readonly { address: string }[],
      cards: readonly CardRow[],
    ) => setupStep({ auth: ready, application, vaults, cards })
    expect(step({ status: "none", canCorrect: false }, [], [])).toBe("apply")
    expect(step({ status: "pending", canCorrect: true }, [], [])).toBe("pending")
    expect(step({ status: "declined", canCorrect: false }, [], [])).toBe("declined")
    expect(step(approved, [], [])).toBe("createVault")
    expect(step(approved, vault, [])).toBe("issueCard")
    expect(step(approved, vault, [card({ activeFrom: undefined })])).toBe("addCard")
    expect(step(approved, vault, [card()])).toBe("ready")
  })

  it("does not count a cancelled card as the Vault's card", () => {
    const cards = [card({ status: "cancelled" })]
    expect(currentCard(cards)).toBeUndefined()
    expect(setupStep({ auth: ready, application: approved, vaults: vault, cards })).toBe(
      "issueCard",
    )
  })
})

describe("card state", () => {
  it("is active once the vault knows the card and its wait is over", () => {
    expect(cardState(card(), NOW)).toBe("active")
    expect(cardState(card({ activeFrom: NOW + 60 }), NOW)).toBe("settingUp")
  })

  it("ranks an exit lock and a provider lock over the user's lock", () => {
    expect(cardState(card({ userLock: true }), NOW)).toBe("locked")
    expect(cardState(card({ userLock: true, providerLock: "liftable" }), NOW)).toBe(
      "providerLocked",
    )
    expect(cardState(card({ providerLock: "final" }), NOW)).toBe("providerClosed")
    expect(cardState(card({ systemLock: true, providerLock: "final" }), NOW)).toBe("exitLocked")
    expect(cardState(card({ status: "cancelled" }), NOW)).toBe("cancelled")
  })
})

describe("home view", () => {
  it("shows what the card can spend now and what is held", () => {
    const view = homeView(card(), summary(), NOW)
    expect(view.spendNow).toBe(41_260n * CENT)
    expect([view.dollars, view.cents]).toEqual(["$412", ".60"])
    expect(view.canSpend).toBe(true)
  })

  it("shows nothing to spend while the card cannot spend", () => {
    const view = homeView(card({ userLock: true }), summary(), NOW)
    expect(view.spendNow).toBe(0n)
    expect(view.canSpend).toBe(false)
  })
})

describe("why funds are not withdrawable", () => {
  it("gives one line for each reason the Card System names", () => {
    const lines = withdrawBlocks(summary({ reasons: ["buffer", "shortfall", "other"] }))
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain(usdUnits(5_000n * CENT))
  })

  it("lists only the deposits that are not available yet", () => {
    const lines = pendingDepositLines(
      [
        { amount: 10_00n * CENT, availableAt: NOW + 600 },
        { amount: 5_00n * CENT, availableAt: NOW - 10 },
      ],
      NOW,
      NOW * 1000,
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(usdUnits(10_00n * CENT))
  })
})

describe("caps", () => {
  it("shows the pending caps beside the caps now", () => {
    const view = capsView(
      summary({ pendingCaps: { perTxn: 1n * CENT, perDay: 2n * CENT, from: NOW + 60 } }),
      NOW * 1000,
    )
    expect(view.pending).toBeDefined()
    expect(capsView(summary(), NOW * 1000).pending).toBeUndefined()
  })
})

describe("transactions", () => {
  it("signs a purchase as a debit and a refund as a credit", () => {
    expect(transactionRow(tx(), NOW * 1000)).toMatchObject({ amount: "−$64.99", tone: "debit" })
    expect(
      transactionRow(tx({ amountCents: -1_200n, status: "refunded" }), NOW * 1000),
    ).toMatchObject({ amount: "+$12.00", tone: "credit" })
  })

  it("strikes a declined purchase", () => {
    expect(transactionRow(tx({ status: "declined" }), NOW * 1000).tone).toBe("struck")
  })

  it("explains a decline in words, and has a fallback for a code it does not know", () => {
    expect(declineWords("PER_DAY_CAP")).toBe(declines.PER_DAY_CAP)
    expect(declineWords("NEW_CODE")).toBe(declineFallback)
    expect(declineWords(undefined)).toBe(declineFallback)
  })

  it("adds the decline reason, local amount and FX fee to the detail", () => {
    const lines = transactionDetail(
      tx({
        status: "declined",
        declineReason: "SYSTEM",
        localAmount: LOCAL_AMOUNT,
        localCurrency: LOCAL_CURRENCY,
        fxFeeCents: FX_FEE,
      }),
      card(),
    )
    const values = lines.map((l) => l.value)
    expect(values).toContain(declines.SYSTEM)
    expect(values).toContain([LOCAL_AMOUNT, LOCAL_CURRENCY].join(" "))
    expect(values).toContain(usdFromCents(FX_FEE))
    expect(values).toContain(["••••", card().last4].join(" "))
  })
})

describe("card history", () => {
  it("lists cancelled and replaced cards, and not the live one", () => {
    const rows = cardHistory([
      card({
        id: "old",
        last4: "1111",
        retiredFrom: NOW - 10,
        status: "cancelled",
        replacedBy: "c1",
      }),
      card(),
    ])
    expect(rows.map((r) => r.id)).toEqual(["old"])
    expect(rows[0]!.line).toContain("4821")
  })
})

describe("independent withdrawal", () => {
  const exit = { amount: 100_00n * CENT, payoutAt: NOW + 300, paidOut: 0n }

  it("waits for the delay, then offers the payout", () => {
    expect(exitView(summary({ exit }), NOW)?.ready).toBe(false)
    expect(exitView(summary({ exit }), NOW + 300)?.ready).toBe(true)
  })

  it("is done once the whole amount is paid out", () => {
    const view = exitView(summary({ exit: { ...exit, paidOut: exit.amount } }), NOW + 400)
    expect(view?.ready).toBe(false)
    expect(view?.left).toBe(0n)
  })

  it("is absent with no request", () => {
    expect(exitView(summary(), NOW)).toBeUndefined()
  })
})
