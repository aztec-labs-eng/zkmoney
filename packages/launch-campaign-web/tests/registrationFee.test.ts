import { afterEach, describe, expect, it, vi } from "vitest"
import { buyTagHelper, depositAmount, depositDollars } from "../src/registration/registrationFee"

describe("registration deposit prompt", () => {
  afterEach(() => vi.unstubAllEnvs())

  // Both routes ask the same deposit: the tag is free on either, so only the fee line differs.
  it("prompts for the deposit each kind is asked for", () => {
    expect(depositAmount("standard")).toBe("2 DAI")
    expect(depositAmount("earned_tag")).toBe("2 DAI")
    expect(depositDollars("standard")).toBe("$2")
    expect(buyTagHelper()).toBe("$2 total · $0.6 fees + $1.4 opening balance")
    expect(buyTagHelper("earned_tag")).toBe("$2 total")
  })

  it("names no deposit at all when this build asks for none", () => {
    vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", "0")
    expect(depositAmount("standard")).toBeNull()
    expect(depositDollars("standard")).toBeNull()
  })
})
