import { describe, expect, it } from "vitest"
import { activationSteps } from "../src/features/onboarding/activationSteps"

describe("activationSteps", () => {
  it("lists the drawn tag as done and the deposit and own tag as remaining", () => {
    expect(activationSteps({ deposited: false, ownTag: false })).toEqual([
      { id: "tag", label: "Tag chosen", done: true },
      { id: "deposit", label: "Deposit funds", done: false },
      { id: "own-tag", label: "Choose your own tag", done: false },
    ])
  })

  it("marks each remaining step done on its own input", () => {
    const done = (deposited: boolean, ownTag: boolean) =>
      activationSteps({ deposited, ownTag }).map((step) => step.done)
    expect(done(true, false)).toEqual([true, true, false])
    expect(done(false, true)).toEqual([true, false, true])
    expect(done(true, true)).toEqual([true, true, true])
  })
})
