import { describe, expect, it } from "vitest"
import { canManualRegistrationSweep } from "../src/features/onboarding/registrationSweep"

describe("canManualRegistrationSweep", () => {
  const base = { phase: "awaiting_deposit", sweptAt: undefined, sweepTxHash: undefined } as const

  it("offers on a pending record, funded or not", () => {
    expect(canManualRegistrationSweep({ ...base })).toBe(true)
    expect(canManualRegistrationSweep({ ...base, phase: "funded" })).toBe(true)
  })

  it("never offers once a sweep is submitted, observed, or the record is settled", () => {
    expect(canManualRegistrationSweep({ ...base, sweepTxHash: "0x1" })).toBe(false)
    expect(canManualRegistrationSweep({ ...base, sweptAt: 1 })).toBe(false)
    expect(canManualRegistrationSweep({ ...base, phase: "confirmed" })).toBe(false)
    expect(canManualRegistrationSweep({ ...base, phase: "failed_taken" })).toBe(false)
  })
})
