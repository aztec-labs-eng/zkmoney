import { describe, expect, it } from "vitest"
import { REGISTRATION_SWEEP_FEE } from "@obsidion/l1-contracts/deploy/index.js"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import {
  assertSandboxRegistrationPricing,
  SANDBOX_REGISTRATION_EARNED_MIN,
  SANDBOX_REGISTRATION_FEE,
  SANDBOX_REGISTRATION_MIN,
  type SandboxRegistrationAmounts,
} from "../scripts/sandboxRegistration.js"

const defaults: SandboxRegistrationAmounts = {
  min: SANDBOX_REGISTRATION_MIN,
  fee: SANDBOX_REGISTRATION_FEE,
  ask: REGISTRATION_ASK_DEPOSIT_TOTAL.standard,
  earnedMin: SANDBOX_REGISTRATION_EARNED_MIN,
  sweepFee: REGISTRATION_SWEEP_FEE,
  earnedAsk: REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag,
}

const overAskMin = defaults.ask - SANDBOX_REGISTRATION_FEE + 1n

describe("assertSandboxRegistrationPricing", () => {
  it("passes on the schedule the deploy uses unaltered", () => {
    expect(() => assertSandboxRegistrationPricing(defaults)).not.toThrow()
  })

  it("refuses a sweep fee that lifts the earned floor over its ask", () => {
    const amounts = { ...defaults, sweepFee: 10n ** 18n }

    expect(() => assertSandboxRegistrationPricing(amounts)).toThrow(
      new RegExp(
        `earned_tag registration floor \\(${
          10n ** 18n + SANDBOX_REGISTRATION_EARNED_MIN
        }\\) exceeds .*${defaults.earnedAsk}`,
      ),
    )
  })

  it("refuses a standard minimum that lifts its floor over the ask", () => {
    const amounts = { ...defaults, min: overAskMin }

    expect(() => assertSandboxRegistrationPricing(amounts)).toThrow(/standard registration floor/)
  })

  it("takes a raised ask on a schedule its default ask could not carry", () => {
    const raised = { ...defaults, min: overAskMin }

    expect(() => assertSandboxRegistrationPricing(raised)).toThrow()
    expect(() =>
      assertSandboxRegistrationPricing({ ...raised, ask: raised.ask + 10n ** 18n }),
    ).not.toThrow()
  })

  it("refuses a lowered ask the deploy's own schedule outgrew", () => {
    const amounts = { ...defaults, earnedAsk: SANDBOX_REGISTRATION_EARNED_MIN }

    expect(() => assertSandboxRegistrationPricing(amounts)).toThrow(/earned_tag registration floor/)
  })
})
