import { afterEach, describe, expect, it, vi } from "vitest"
import { formatUnits } from "viem"
import {
  REGISTRATION_ASK_DEPOSIT_TOTAL,
  REGISTRATION_SCHEDULE_DEFAULTS,
} from "@obsidion/core/constants"
import { buyTagHelper, depositAmount, depositDollars } from "../src/registration/registrationFee"

const ASK = REGISTRATION_ASK_DEPOSIT_TOTAL
const TAG =
  REGISTRATION_SCHEDULE_DEFAULTS.standard.fee - REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.fee
const FEES = 6n * 10n ** 17n
/** Dollars with cents only when present, as the prompt prints them. */
const usd = (units: bigint) => {
  const whole = formatUnits(units, 18)
  return whole.includes(".") ? `$${Number(whole).toFixed(2)}` : `$${whole}`
}

describe("registration deposit prompt", () => {
  afterEach(() => vi.unstubAllEnvs())

  // The route the reservation took decides the prompt, so the two kinds quote different figures.
  it("prompts for the deposit each kind is asked for", () => {
    expect(depositAmount("standard")).toBe(`${formatUnits(ASK.standard, 18)} DAI`)
    expect(depositAmount("earned_tag")).toBe(`${formatUnits(ASK.earned_tag, 18)} DAI`)
    expect(depositDollars("standard")).toBe(usd(ASK.standard))
    expect(buyTagHelper()).toBe(
      `${usd(ASK.standard)} total · ${usd(TAG)} tag + ${usd(FEES)} fees + ${usd(
        ASK.standard - TAG - FEES,
      )} opening balance`,
    )
    expect(buyTagHelper("earned_tag")).toBe(`${usd(ASK.earned_tag)} total`)
  })

  it("rounds the dollar figure up to the cent, never below the exact ask", () => {
    vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", "10004000000000000000")
    expect(depositAmount("standard")).toBe("10.004 DAI")
    expect(depositDollars("standard")).toBe("$10.01")
  })

  it("drops the fees when none are charged, and the split when no balance is left", () => {
    vi.stubEnv("VITE_REGISTRATION_NETWORK_FEES_TOTAL", "0")
    expect(buyTagHelper()).toBe(
      `${usd(ASK.standard)} total · ${usd(TAG)} tag + ${usd(ASK.standard - TAG)} opening balance`,
    )
    vi.stubEnv("VITE_REGISTRATION_NETWORK_FEES_TOTAL", String(ASK.standard))
    expect(buyTagHelper()).toBe(`${usd(ASK.standard)} total`)
  })

  it("names no deposit at all when this build asks for none", () => {
    vi.stubEnv("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL", "0")
    expect(depositAmount("standard")).toBeNull()
    expect(depositDollars("standard")).toBeNull()
  })
})
