import { afterEach, describe, expect, it, vi } from "vitest"
import { buyTagHelper, depositAmount, depositDollars } from "../src/registration/registrationFee"

describe("registration deposit prompt", () => {
  afterEach(() => vi.unstubAllEnvs())

  // The route the reservation took decides the prompt, so the two kinds quote different figures.
  it("prompts for the deposit each kind is asked for", () => {
    expect(depositAmount("standard")).toBe("10 DAI")
    expect(depositAmount("earned_tag")).toBe("5 DAI")
    expect(depositDollars("standard")).toBe("$10")
    expect(buyTagHelper()).toBe("$10 total · $5 tag + $0.60 fees + $4.40 opening balance")
    expect(buyTagHelper("earned_tag")).toBe("$5 total")
  })

  it("rounds the dollar figure up to the cent, never below the exact ask", () => {
    vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", "10004000000000000000")
    expect(depositAmount("standard")).toBe("10.004 DAI")
    expect(depositDollars("standard")).toBe("$10.01")
  })

  it("drops the fees when none are charged, and the split when no balance is left", () => {
    vi.stubEnv("VITE_REGISTRATION_NETWORK_FEES_TOTAL", "0")
    expect(buyTagHelper()).toBe("$10 total · $5 tag + $5 opening balance")
    vi.stubEnv("VITE_REGISTRATION_NETWORK_FEES_TOTAL", "5000000000000000000")
    expect(buyTagHelper()).toBe("$10 total")
  })

  it("names no deposit at all when this build asks for none", () => {
    vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", "0")
    expect(depositAmount("standard")).toBeNull()
    expect(depositDollars("standard")).toBeNull()
  })
})
