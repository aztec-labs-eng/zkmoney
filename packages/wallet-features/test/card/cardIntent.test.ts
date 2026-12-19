import { describe, expect, it } from "vitest"
import { cardControlIntent, parseCardAmount } from "../../src/card/cardIntent"
import type { CardSnapshot } from "../../src/card/cardView"
const snapshot: CardSnapshot = {
  holderStatus: "active",
  capsEffective: { perTransaction: "1000", perDay: "2000" },
  capsConfirmed: null,
  caps: { revision: "7", perTransaction: "1000", perDay: "2000", processorStatus: "pending" },
  cards: [
    {
      id: "card-1",
      status: "active",
      user_lock_desired: false,
      provider_restriction: "none",
      user_intent_revision: "3",
    },
  ],
  vaults: [],
}
describe("card control intents", () => {
  it.each([
    ["1.23", 123n],
    ["1.234", undefined],
    ["1e2", undefined],
    ["0", undefined],
  ] as const)("keeps input %s exact", (input, expected) => {
    expect(parseCardAmount(input, 2)).toBe(expected)
  })
  it("binds loaded control revisions without a Vault cap transaction", () => {
    expect(cardControlIntent("lock", {}, snapshot, 2, "card-1")).toEqual({
      method: "PUT",
      path: "/card/cards/card-1/lock",
      payload: { locked: true, expectedRevision: "3" },
    })
    expect(
      cardControlIntent("caps", { perTransaction: "10.00", perDay: "20.00" }, snapshot, 2),
    ).toEqual({
      method: "PUT",
      path: "/card/caps",
      payload: { perTransaction: "1000", perDay: "2000", expectedRevision: "7" },
    })
  })
})

it("requires a selected live card for lock but keeps caps at holder level", () => {
  const replaced = {
    ...snapshot,
    cards: [{ ...snapshot.cards[0]!, id: "closed", status: "closed" }, ...snapshot.cards],
  }
  expect(cardControlIntent("lock", {}, replaced, 2, "closed")).toBeUndefined()
  expect(cardControlIntent("lock", {}, replaced, 2, "card-1")?.path).toBe("/card/cards/card-1/lock")
  expect(
    cardControlIntent("caps", { perTransaction: "1", perDay: "2" }, { ...snapshot, cards: [] }, 2)
      ?.path,
  ).toBe("/card/caps")
})
