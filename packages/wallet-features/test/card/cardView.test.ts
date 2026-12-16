import type { CardSummary, CardTransaction, VaultSummary } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import copy from "../../src/card/card.copy"
import {
  balanceView,
  capsStatus,
  cardChip,
  cardStage,
  cardVault,
  controlStatus,
  exitStage,
  heldBackRows,
  liveCard,
  lockReason,
  pastCards,
  timeline,
  usdToCents,
} from "../../src/card/cardView"
import type { CardOverview } from "../../src/flows/card/cardOverview"

const VAULT: VaultSummary = {
  address: "0xaaa",
  index: 0,
  funded: true,
  finalBalanceCents: 45000,
  availableCents: 41260,
  withdrawableCents: 39260,
  bufferCents: 2000,
  owedCents: 0,
  heldCents: 3740,
  shortfallCents: 0,
  pendingDeposits: [{ cents: 500, visibleBy: "soon" }],
  reasons: ["open_purchases", "late_charge_reserve"],
  caps: { perTxn: 50000, perDay: 100000 },
}
const card = (over: Partial<CardSummary>): CardSummary => ({
  id: "c1",
  status: "active",
  last4: "4821",
  locked: false,
  vault: "0xAAA",
  issuedAt: 1,
  ...over,
})
const overview = (over: Partial<CardOverview> = {}): CardOverview => ({
  application: { status: "approved" },
  vaults: [VAULT],
  cards: [],
  transactions: {},
  decisions: [],
  chain: {},
  l2Seconds: 0,
  ...over,
})

describe("cardStage", () => {
  it("walks from the application to the card", () => {
    expect(cardStage(overview({ application: undefined }))).toBe("apply")
    expect(cardStage(overview({ application: { status: "pending" } }))).toBe("reviewing")
    expect(cardStage(overview({ application: { status: "received" } }))).toBe("reviewing")
    expect(cardStage(overview({ application: { status: "declined" } }))).toBe("declined")
    expect(cardStage(overview({ application: { status: "refused" } }))).toBe("declined")
    expect(cardStage(overview({ application: { status: "approved" } }))).toBe("set-up")
    expect(cardStage(overview({ cards: [card({})] }))).toBe("card")
  })

  it("offers the set-up again when every card is past", () => {
    expect(
      cardStage(
        overview({ application: { status: "approved" }, cards: [card({ status: "cancelled" })] }),
      ),
    ).toBe("set-up")
  })
})

describe("cards", () => {
  const cards = [
    card({ id: "old", status: "replaced" }),
    card({ id: "new" }),
    card({ id: "gone", status: "cancelled" }),
  ]

  it("picks the live card and lists the past ones, replaced and cancelled", () => {
    expect(liveCard({ cards })?.id).toBe("new")
    expect(pastCards({ cards }).map((c) => c.id)).toEqual(["gone", "old"])
  })

  it("matches the Vault of the live card whatever the address case", () => {
    expect(cardVault(overview({ cards }))?.address).toBe("0xaaa")
  })

  it("names the chip and the lock reason", () => {
    expect(cardChip(card({}))).toBe("active")
    expect(cardChip(card({ locked: true, lockReason: "user" }))).toBe("locked")
    expect(cardChip(card({ status: "issuing" }))).toBe("setting-up")
    expect(lockReason(card({ locked: true, lockReason: "independent_withdrawal" }))).toBe(
      "independent_withdrawal",
    )
    expect(lockReason(card({}))).toBeUndefined()
    for (const code of ["user", "independent_withdrawal", "provider_blocked"]) {
      expect(copy.card.lockReasons[code]).toBeTruthy()
    }
  })
})

describe("balance", () => {
  it("gives the figures and the reasons funds are held back", () => {
    expect(balanceView(VAULT)).toMatchObject({
      availableCents: 41260,
      vaultTotalCents: 45000,
      heldCents: 3740,
      withdrawableCents: 39260,
      pendingDepositCents: 500,
    })
    expect(heldBackRows(VAULT)).toEqual([
      { reason: "open_purchases", cents: 3740 },
      { reason: "late_charge_reserve", cents: 2000 },
      { reason: "deposit_not_final", cents: 500 },
    ])
  })

  it("has words for each reason code the Card System sends", () => {
    for (const reason of [
      "open_purchases",
      "payments_not_final",
      "withdrawal_in_progress",
      "shortfall",
      "late_charge_reserve",
      "deposit_not_final",
    ]) {
      expect(copy.funds.reasons[reason]).toBeTruthy()
    }
  })

  it("has words for each decline code of the authorizer", () => {
    for (const code of [
      "insufficient_funds",
      "per_txn_cap",
      "per_day_cap",
      "program_ceiling",
      "card_locked",
      "card_inactive",
      "card_unknown",
      "vault_exiting",
      "shortfall_unpaid",
      "compliance_restricted",
      "program_paused",
      "system_decline",
    ]) {
      expect(copy.declines[code]).toBeTruthy()
    }
  })
})

describe("caps", () => {
  const chain = {
    caps: {
      perTxn: 100n,
      perDay: 200n,
      pendingPerTxn: 300n,
      pendingPerDay: 400n,
      pendingFrom: 1000n,
    },
  }

  it("shows the Vault's pending change until it starts", () => {
    expect(capsStatus(VAULT, chain, 999)).toEqual({
      perTxnCents: 100,
      perDayCents: 200,
      pending: { perTxnCents: 300, perDayCents: 400, fromSeconds: 1000 },
    })
    expect(capsStatus(VAULT, chain, 1000)).toEqual({
      perTxnCents: 300,
      perDayCents: 400,
      pending: undefined,
    })
  })

  it("falls back to the Card System's figures while the Vault cannot be read", () => {
    expect(capsStatus(VAULT, undefined, 5)).toEqual({
      perTxnCents: 50000,
      perDayCents: 100000,
      pending: undefined,
    })
    const pending = {
      ...VAULT,
      caps: { ...VAULT.caps, pending: { perTxn: 1, perDay: 2, from: 77 } },
    }
    expect(capsStatus(pending, undefined, 5).pending).toEqual({
      perTxnCents: 1,
      perDayCents: 2,
      fromSeconds: 77,
    })
  })
})

describe("independent withdrawal stage", () => {
  it("is none, waiting, due and done", () => {
    expect(exitStage(undefined, 5)).toEqual({ kind: "none" })
    expect(exitStage({ requested: 0n, paidOut: 0n, payoutAt: 0n }, 5)).toEqual({ kind: "none" })
    expect(exitStage({ requested: 10n, paidOut: 0n, payoutAt: 100n }, 99)).toEqual({
      kind: "waiting",
      payoutAtSeconds: 100,
      leftUnits: 10n,
    })
    expect(exitStage({ requested: 10n, paidOut: 4n, payoutAt: 100n }, 100)).toEqual({
      kind: "due",
      leftUnits: 6n,
    })
    expect(exitStage({ requested: 10n, paidOut: 10n, payoutAt: 100n }, 500)).toEqual({
      kind: "done",
    })
  })
})

describe("timeline", () => {
  const tx = (over: Partial<CardTransaction>): CardTransaction => ({
    id: "t",
    status: "pending",
    authTime: 100,
    cents: 3740,
    capturedCents: 0,
    creditedCents: 0,
    shortfallCents: 0,
    merchant: "Taqueria",
    mcc: "5812",
    localAmount: null,
    ...over,
  })

  it("signs purchases, refunds and settled debits, and sorts newest first", () => {
    const rows = timeline(
      [
        tx({ id: "a", authTime: 100 }),
        tx({ id: "b", authTime: 200, status: "completed", capturedCents: 6499 }),
        tx({ id: "c", authTime: 300, status: "refund", creditedCents: 1200 }),
      ],
      [],
    )
    expect(rows.map((r) => [r.id, r.cents])).toEqual([
      ["c", 1200],
      ["b", -6499],
      ["a", -3740],
    ])
  })

  it("adds a decline that no purchase row shows, with its reason", () => {
    const rows = timeline(
      [tx({ id: "a", authTime: 100 })],
      [
        {
          request_id: "r1",
          approved: false,
          reason: "per_day_cap",
          amount: 599,
          decided_at: 150,
          txn: null,
        },
        {
          request_id: "r2",
          approved: true,
          reason: "approved",
          amount: 3740,
          decided_at: 100,
          txn: "a",
        },
      ],
    )
    expect(rows.map((r) => r.id)).toEqual(["r1", "a"])
    expect(rows[0]).toMatchObject({ status: "declined", declineCode: "per_day_cap", cents: -599 })
  })

  it("gives a declined purchase row the reason of its decision", () => {
    const rows = timeline(
      [tx({ id: "a", status: "declined" })],
      [
        {
          request_id: "r1",
          approved: false,
          reason: "card_locked",
          amount: 1,
          decided_at: 1,
          txn: "a",
        },
      ],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]!.declineCode).toBe("card_locked")
  })

  it("reads ISO times", () => {
    const rows = timeline([tx({ authTime: "1970-01-01T00:01:40.000Z" })], [])
    expect(rows[0]!.atSeconds).toBe(100)
  })
})

describe("amounts", () => {
  it("reads dollar amounts as cents", () => {
    expect(usdToCents("12.5")).toBe(1250n)
    expect(usdToCents("1,284.50")).toBe(128450n)
    expect(usdToCents("7")).toBe(700n)
    expect(usdToCents("0.01")).toBe(1n)
  })

  it("refuses text that is not an amount", () => {
    expect(usdToCents("")).toBeUndefined()
    expect(usdToCents("1.234")).toBeUndefined()
    expect(usdToCents("-5")).toBeUndefined()
    expect(usdToCents("abc")).toBeUndefined()
  })
})

describe("control of a Vault", () => {
  const note = (current: string, pending: string, pendingFrom: bigint) => ({
    current,
    pending,
    pendingFrom,
  })

  it("is yours, another's, or unknown", () => {
    expect(controlStatus(note("0xA", "0x0", 0n), "0xa", 5)).toEqual({ kind: "yours" })
    expect(controlStatus(note("0xB", "0x0", 0n), "0xa", 5)).toEqual({ kind: "other" })
    expect(controlStatus(undefined, "0xa", 5)).toEqual({ kind: "unknown" })
  })

  it("keeps the old controller until the pending change starts, then moves", () => {
    expect(controlStatus(note("0xB", "0xA", 100n), "0xa", 99)).toEqual({
      kind: "pending",
      fromSeconds: 100,
      mine: true,
    })
    expect(controlStatus(note("0xB", "0xA", 100n), "0xa", 100)).toEqual({ kind: "yours" })
    expect(controlStatus(note("0xA", "0xB", 100n), "0xa", 100)).toEqual({ kind: "other" })
  })
})
