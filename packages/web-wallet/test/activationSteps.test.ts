import { describe, expect, it } from "vitest"
import { activationSteps } from "../src/features/onboarding/activationSteps"

describe("activationSteps", () => {
  it("asks for the tag to be confirmed before the deposit", () => {
    expect(activationSteps({ tag: "niall", confirmed: false, deposited: false })).toEqual([
      { id: "tag", label: "Tag allocated", done: true },
      { id: "confirm", label: "Confirm your tag", done: false },
      { id: "deposit", label: "Deposit funds", done: false },
      { id: "claim", label: "Claiming @niall", done: false, busy: false },
    ])
  })

  it("runs the claim once funds are in", () => {
    const steps = activationSteps({ tag: "niall", confirmed: true, deposited: true })
    expect(steps.map((s) => s.done)).toEqual([true, true, true, false])
    expect(steps[3].busy).toBe(true)
  })

  it("a golden ticket has only the confirmed tag and its registration", () => {
    expect(
      activationSteps({ tag: "niall", confirmed: false, deposited: false, ticket: true }),
    ).toEqual([
      { id: "tag", label: "Tag confirmed", done: true },
      { id: "register", label: "Registering @niall", done: false, busy: true },
    ])
  })
})
