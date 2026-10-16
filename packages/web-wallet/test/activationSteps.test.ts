import { describe, expect, it } from "vitest"
import {
  activationSteps,
  activationStepNumber,
  ACTIVATION_STEP_COUNT,
} from "../src/features/onboarding/activationSteps"

const current = (steps: ReturnType<typeof activationSteps>) => steps.find((step) => !step.done)?.id

describe("activationSteps", () => {
  it("starts with the tag choice before a passkey or deposit", () => {
    const steps = activationSteps({ tagChosen: false, account: false, deposited: false })
    expect(steps.map((step) => step.id)).toEqual(["tag", "passkey", "deposit"])
    expect(current(steps)).toBe("tag")
    expect(ACTIVATION_STEP_COUNT).toBe(3)
    expect(steps.map((step) => activationStepNumber(step.id))).toEqual([1, 2, 3])
  })

  it("asks for a passkey after the tag choice", () => {
    expect(current(activationSteps({ tagChosen: true, account: false, deposited: false }))).toBe("passkey")
  })

  it("asks for a deposit once the account exists, including a restored account", () => {
    const steps = activationSteps({ tagChosen: false, account: true, deposited: false })
    expect(current(steps)).toBe("deposit")
    expect(steps.map((step) => step.done)).toEqual([true, true, false])
    expect(steps[2].busy).toBe(false)
  })

  it("runs activation once funds are in", () => {
    const steps = activationSteps({ tagChosen: true, account: true, deposited: true })
    expect(current(steps)).toBe("deposit")
    expect(steps[2].busy).toBe(true)
  })

  it("lets a golden ticket fund activation", () => {
    const steps = activationSteps({ tagChosen: true, account: true, deposited: false, ticket: true })
    expect(steps.map((step) => step.done)).toEqual([true, true, false])
    expect(steps[2].busy).toBe(true)
  })
})
