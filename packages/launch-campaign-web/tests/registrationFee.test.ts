import { afterEach, describe, expect, it, vi } from "vitest"
import { buyTagHelper, depositAmount, depositDollars } from "../src/registration/registrationFee"

describe("registration deposit prompt", () => {
  afterEach(() => vi.unstubAllEnvs())

  // The route the reservation took decides the prompt, so the two kinds quote different figures.
  it("prompts for the deposit each kind is asked for", () => {
    expect(depositAmount("standard")).toBe("15 DAI")
    expect(depositAmount("earned_tag")).toBe("5 DAI")
    expect(depositDollars("standard")).toBe("$15")
    expect(buyTagHelper()).toBe("$15 total · $5 tag + $10 opening balance")
    expect(buyTagHelper("earned_tag")).toBe("$5 total")
  })

  it("names no deposit at all when this build asks for none", () => {
    vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", "0")
    expect(depositAmount("standard")).toBeNull()
    expect(depositDollars("standard")).toBeNull()
  })
})
