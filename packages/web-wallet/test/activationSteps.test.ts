import { describe, expect, it } from "vitest"
import { activationSteps } from "../src/features/onboarding/activationSteps"

describe("activationSteps", () => {
  it("lists the drawn tag as done and the deposit and own tag as remaining", () => {
    expect(activationSteps({ tag: "niall", deposited: false, ownTag: false })).toEqual([
      { id: "tag", label: "Tag chosen", done: true },
      { id: "deposit", label: "Deposit funds", done: false },
      { id: "own-tag", label: "Choose your own tag", done: false },
    ])
  })

  it("marks the own tag done once the user picked it", () => {
    const done = activationSteps({ tag: "niall", deposited: false, ownTag: true }).map(
      (s) => s.done,
    )
    expect(done).toEqual([true, false, true])
  })

  it("turns the last step into the running claim once funds are in", () => {
    for (const ownTag of [false, true]) {
      expect(activationSteps({ tag: "niall", deposited: true, ownTag })[2]).toEqual({
        id: "claim",
        label: "Claiming @niall",
        done: false,
        busy: true,
      })
    }
  })
})
