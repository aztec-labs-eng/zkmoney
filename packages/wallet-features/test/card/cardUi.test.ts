import { describe, expect, it } from "vitest"
import { cardUiTransition, initialCardUi, type CardUiEvent } from "../../src/card/cardUi"

const run = (...events: CardUiEvent[]) => events.reduce(cardUiTransition, initialCardUi)

describe("Card tab state", () => {
  it("offers cards only in a listed country, whatever the case", () => {
    expect(
      run({ type: "country", country: "mx" }, { type: "checked", offered: ["MX"] }).eligibility,
    ).toBe("available")
    expect(
      run({ type: "country", country: "US" }, { type: "checked", offered: ["MX"] }).eligibility,
    ).toBe("unavailable")
    expect(run({ type: "checked", offered: ["MX"] }).eligibility).toBe("unavailable")
  })

  it("resets the check when the country changes", () => {
    const s = run(
      { type: "country", country: "MX" },
      { type: "checked", offered: ["MX"] },
      { type: "country", country: "US" },
    )
    expect(s.eligibility).toBe("unchecked")
  })

  it("hides revealed card details when the panel closes", () => {
    const card = { pan: "4111", expiry: "12/29", cvv: "123" }
    const shown = run({ type: "open", panel: "reveal" }, { type: "revealed", card })
    expect(shown.revealed).toEqual(card)
    expect(cardUiTransition(shown, { type: "close" }).revealed).toBeUndefined()
    expect(cardUiTransition(shown, { type: "hide" }).revealed).toBeUndefined()
  })

  it("clears the busy state on a failure and keeps the error", () => {
    const err = new Error("x")
    const s = run({ type: "begin", busy: "fund" }, { type: "failed", error: err })
    expect(s.busy).toBeUndefined()
    expect(s.error).toBe(err)
  })

  it("tracks the setup steps and ends with a done code", () => {
    const s = run(
      { type: "begin", busy: "setup" },
      { type: "step", step: "vault" },
      { type: "step", step: "card" },
    )
    expect(s.setupStep).toBe("card")
    const done = cardUiTransition(s, { type: "done", done: "applied" })
    expect(done).toMatchObject({ busy: undefined, setupStep: undefined, done: "applied" })
  })
})
