import type { CardSummary, CardView } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { cardFigures, cardPhase, pendingPurchases, type SetupFacts } from "../../src/card/cardSetup"

const card = (status: CardView["status"]): CardView => ({
  cardId: "c1",
  status,
  last4: "4242",
  providerCardId: "card_1",
  vault: null,
  locked: false,
  liftable: true,
})
const summary = (c: CardView | null, over: Partial<CardSummary> = {}): CardSummary => ({
  card: c,
  delayed: false,
  keysLoaded: true,
  owedCents: "0",
  history: [],
  ...over,
})
const facts = (over: Partial<SetupFacts>): SetupFacts => ({
  application: undefined,
  summary: undefined,
  vaultHoldsCard: false,
  vaultFunds: 0n,
  ...over,
})

describe("cardPhase", () => {
  it.each([
    [facts({}), "apply"],
    [facts({ application: "pending", summary: summary(null) }), "pending"],
    [facts({ application: "needs_information", summary: summary(null) }), "needsInformation"],
    [facts({ application: "declined", summary: summary(null) }), "declined"],
    [facts({ application: "approved", summary: summary(null) }), "issue"],
    [facts({ application: "approved", summary: summary(card("issuing")) }), "delayed"],
    [facts({ application: "approved", summary: summary(card("issued")) }), "vault"],
    [
      facts({ application: "approved", summary: summary(card("issued")), vaultHoldsCard: true }),
      "register",
    ],
    [
      facts({
        application: "approved",
        summary: summary(card("active"), { keysLoaded: false }),
        vaultHoldsCard: true,
      }),
      "register",
    ],
    [
      facts({ application: "approved", summary: summary(card("active")), vaultHoldsCard: true }),
      "fund",
    ],
    [
      facts({
        application: "approved",
        summary: summary(card("active")),
        vaultHoldsCard: true,
        vaultFunds: 1n,
      }),
      "ready",
    ],
  ] as const)("resumes at the first unfinished step (%#)", (given, phase) => {
    expect(cardPhase(given)).toBe(phase)
  })

  it("asks for a new registration when the Card System lost the keys, with no other user step", () => {
    const lost = facts({
      application: "approved",
      summary: summary(card("active"), { keysLoaded: false }),
      vaultHoldsCard: true,
      vaultFunds: 5n,
    })
    expect(cardPhase(lost)).toBe("register")
  })
})

describe("cardFigures", () => {
  it("subtracts pending purchases from funds and card credit, never below zero", () => {
    expect(cardFigures({ available: 1_000n, cardCredit: 300n }, [200n, 100n])).toEqual({
      deposited: 1_000n,
      cardCredit: 300n,
      spendable: 1_000n,
    })
    expect(cardFigures({ available: 100n, cardCredit: 0n }, [500n]).spendable).toBe(0n)
  })

  it("reads pending purchases from the provider list, skipping credits and settled ones", () => {
    const list = [
      { id: "a", spend: { status: "pending", amount: 1200, merchantName: "CAFE" } },
      { id: "b", spend: { status: "completed", amount: 500 } },
      { id: "c", spend: { status: "pending", amount: -300 } },
      { nope: true },
    ]
    expect(pendingPurchases(list)).toEqual([{ id: "a", cents: 1200n, merchant: "CAFE" }])
  })
})
