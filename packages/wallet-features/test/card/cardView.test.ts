/** The Card screen's Selectors: which screen shows, and how card amounts and rows read. */
import { describe, expect, it } from "vitest"
import type {
  Card,
  CardApplicationStatus,
  CardTransactionDetails,
  CardVaultState,
  QueryState,
} from "@obsidion/front-core/headless"
import {
  cardAmount,
  oldVaultView,
  selectCardDetail,
  selectCardRows,
  selectCardScreen,
  vaultFigures,
  waitlistRegionOf,
} from "../../src/card/cardView"

const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const pending: QueryState<never> = { status: "pending", refreshing: false }
const failed: QueryState<never> = { status: "failed", error: new Error("down"), refreshing: false }

const card = (cardId: string, status: Card["status"] = "active"): Card => ({
  cardId,
  last4: cardId.slice(-4),
  status,
  locked: false,
})
const set: CardVaultState = { set: true, available: 1n, held: 0n, cardCredit: 0n }

describe("selectCardScreen", () => {
  it.each<
    [
      string,
      QueryState<CardApplicationStatus>,
      QueryState<readonly Card[]>,
      QueryState<CardVaultState>,
      string,
    ]
  >([
    ["the application read is out", pending, pending, pending, "loading"],
    ["the application read failed", failed, pending, pending, "failed"],
    ["the caller never applied", ready("none"), pending, pending, "apply"],
    ["the provider reviews it", ready("pending"), pending, pending, "pending"],
    ["the provider declined it", ready("declined"), pending, pending, "declined"],
    ["the cards read failed", ready("approved"), failed, pending, "failed"],
    [
      "a failed refresh beside the cached cards",
      ready("approved"),
      { ...ready([card("a-4821")]), error: new Error("down") },
      ready(set),
      "failed",
    ],
    ["approved with no card", ready("approved"), ready([]), pending, "setup"],
    [
      "the only card is cancelled",
      ready("approved"),
      ready([card("a-4821", "cancelled")]),
      pending,
      "cancelled",
    ],
    [
      "the card's vault read is out",
      ready("approved"),
      ready([card("a-4821")]),
      pending,
      "loading",
    ],
    ["the card's vault read failed", ready("approved"), ready([card("a-4821")]), failed, "failed"],
    [
      "the card has no vault",
      ready("approved"),
      ready([card("a-4821")]),
      ready({ set: false }),
      "setup",
    ],
    [
      "the card and its vault are set",
      ready("approved"),
      ready([card("a-4821")]),
      ready(set),
      "card",
    ],
  ])("shows %s as %s", (_, application, cards, vault, kind) => {
    expect(selectCardScreen(application, cards, vault).kind).toBe(kind)
  })

  it("picks the newest card that works over an older cancelled one", () => {
    const screen = selectCardScreen(
      ready("approved"),
      ready([card("old-4821", "cancelled"), card("new-9307")]),
      ready(set),
    )
    expect(screen).toEqual({ kind: "card", card: card("new-9307") })
  })
})

describe("oldVaultView", () => {
  it.each<[string, QueryState<CardVaultState>, string]>([
    ["the read is out", pending, "loading"],
    ["the first read failed", failed, "failed"],
    ["no vault", ready({ set: false }), "empty"],
    ["nothing left", ready({ set: true, available: 0n, held: 0n, cardCredit: 0n }), "empty"],
    ["only held funds", ready({ set: true, available: 0n, held: 3740n, cardCredit: 0n }), "funds"],
    ["available funds", ready({ set: true, available: 1n, held: 0n, cardCredit: 0n }), "funds"],
  ])("shows %s as %s", (_, state, kind) => {
    expect(oldVaultView(state).kind).toBe(kind)
  })
})

describe("waitlistRegionOf", () => {
  it.each([
    ["US", "US"],
    ["GB", "UK"],
    ["DE", "EU"],
    ["MX", "LATAM"],
    ["JP", "OTHER"],
  ])("puts %s in %s", (country, region) => {
    expect(waitlistRegionOf(country)).toBe(region)
  })
})

describe("cardAmount", () => {
  it.each([
    ["12.5", "USD", "", "$12.50"],
    ["1234567.5", "USD", "−", "−$1,234,567.50"],
    ["12", "USD", "+", "+$12.00"],
    ["0.125", "BHD", "", "0.125 BHD"],
    ["500", "MXN", "", "500.00 MXN"],
  ] as const)("shows %s %s as %s%s", (amount, currency, sign, shown) => {
    expect(cardAmount(amount, currency, sign)).toBe(shown)
  })
})

const NOW = Date.parse("2026-12-04T12:00:00Z")
const tx = (
  transactionId: string,
  state: CardTransactionDetails["state"],
  extra: Partial<CardTransactionDetails> = {},
): CardTransactionDetails => ({
  transactionId,
  state,
  amount: "10",
  currency: "USD",
  date: "2026-12-01T10:00:00Z",
  merchantName: transactionId,
  ...extra,
})

describe("selectCardRows", () => {
  it("puts pending rows first and shows a refund as funds coming back", () => {
    const rows = selectCardRows(
      [tx("amazon", "settled"), tx("califa", "pending"), tx("uber", "refunded")],
      NOW,
    )
    expect(rows.pending.map((r) => r.transactionId)).toEqual(["califa"])
    expect(rows.settled.map((r) => [r.transactionId, r.credit, r.status === undefined])).toEqual([
      ["amazon", false, true],
      ["uber", true, false],
    ])
  })
})

describe("selectCardDetail", () => {
  it("shows the settlement and each merchant field only once the transaction settled", () => {
    const extra = { description: "AMZN MKTP MX", merchant: { order: "#702", hours: "9-5" } }
    const held = selectCardDetail(tx("califa", "pending", extra), card("a-4821"), NOW)
    expect(held.pending).toBe(true)
    expect(held.settlement).toEqual([])
    const settled = selectCardDetail(
      tx("amazon", "settled", { ...extra, settledAt: "2026-12-02T10:00:00Z" }),
      card("a-4821"),
      NOW,
    )
    expect(settled.description).toBe(extra.description)
    // The settled date, then the merchant's two fields.
    expect(settled.settlement.map(([, value]) => value).slice(1)).toEqual(["#702", "9-5"])
  })
})

describe("vaultFigures", () => {
  const DOLLAR = 10n ** 18n
  it("counts the card credit of refunds as available and in the total", () => {
    const figures = vaultFigures({
      available: 475n * (DOLLAR / 100n),
      held: 0n,
      cardCredit: 25n * (DOLLAR / 100n),
    })
    expect(figures.available).toBe("$5.00")
    expect(figures.total).toBe("$5.00")
    expect(figures.credit).toBe("$0.25")
  })

  it("reads no card credit as none", () => {
    expect(vaultFigures({ available: DOLLAR, held: DOLLAR }).total).toBe("$2.00")
  })
})
