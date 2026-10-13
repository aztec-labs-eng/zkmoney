import { describe, expect, it } from "vitest"
import { activationSteps } from "../src/features/onboarding/activationSteps"

describe("activationSteps", () => {
  it("starts one step in and asks for the tag before the deposit", () => {
    expect(activationSteps({ confirmed: false, deposited: false })).toEqual([
      { id: "cypherpunk", done: true },
      { id: "tag", done: false },
      { id: "deposit", done: false, busy: false },
    ])
  })

  it("runs the activation once funds are in", () => {
    const steps = activationSteps({ confirmed: true, deposited: true })
    expect(steps.map((s) => s.done)).toEqual([true, true, false])
    expect(steps[2].busy).toBe(true)
  })

  it("a golden ticket has its tag and is activating", () => {
    const steps = activationSteps({ confirmed: false, deposited: false, ticket: true })
    expect(steps.map((s) => s.done)).toEqual([true, true, false])
    expect(steps[2].busy).toBe(true)
  })
})
