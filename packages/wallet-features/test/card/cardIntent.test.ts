import { describe, expect, it } from "vitest"
import { cardControlIntent, parseCardAmount } from "../../src/card/cardIntent"
import type { CardSnapshot } from "../../src/card/cardView"
const snapshot: CardSnapshot = {
  holderStatus: "active",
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
    expect(cardControlIntent("lock", {}, snapshot, 2)).toEqual({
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
