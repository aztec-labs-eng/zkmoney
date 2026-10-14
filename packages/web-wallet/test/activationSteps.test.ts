import { describe, expect, it } from "vitest"
import { activationSteps } from "../src/features/onboarding/activationSteps"

describe("activationSteps", () => {
  it("asks for the tag, then the passkey, before the deposit", () => {
    expect(activationSteps({ confirmed: false, account: false, deposited: false })).toEqual([
      { id: "tag", done: false },
      { id: "passkey", done: false },
      { id: "deposit", done: false, busy: false },
    ])
  })

  it("runs the activation once funds are in", () => {
    const steps = activationSteps({ confirmed: true, account: true, deposited: true })
    expect(steps.map((s) => s.done)).toEqual([true, true, false])
    expect(steps[2].busy).toBe(true)
  })

  it("a golden ticket is activating", () => {
    const steps = activationSteps({
      confirmed: false,
      account: true,
      deposited: false,
      ticket: true,
    })
    expect(steps.map((s) => s.done)).toEqual([true, true, false])
    expect(steps[2].busy).toBe(true)
  })
})
