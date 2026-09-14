import { describe, expect, it } from "vitest"
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  GOLDEN_TICKET_PROVER_TIP,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"
import { paylinkSignupQuote, registrationSliceGross } from "../src/features/paylink/paylinkSignupQuote"

const DAI = 10n ** 18n
const SWEEP = 5n * 10n ** 17n
const CUT = 25n * 10n ** 16n

describe("paylinkSignupQuote", () => {
  it("a waived tag burns sweep + L1 extras, not the 5 DAI opening min", () => {
    const quote = paylinkSignupQuote({
      paylink: 13n * DAI,
      minimum: 0n,
      fee: SWEEP,
      fundingCut: CUT,
    })
    expect(quote.covers).toBe(true)
    expect(quote.tagWaived).toBe(true)
    expect(quote.tagFee).toBe(0n)
    expect(quote.slice).toBe(registrationSliceGross(0n, SWEEP, CUT))
    expect(quote.slice).toBe(
      SWEEP + CUT + GOLDEN_TICKET_BRIDGE_REMAINDER + WITHDRAW_PROCESSOR_TIP + GOLDEN_TICKET_PROVER_TIP,
    )
    expect(quote.slice < 5n * DAI).toBe(true)
    expect(quote.youReceive).toBe(13n * DAI - SWEEP - CUT - WITHDRAW_PROCESSOR_TIP - GOLDEN_TICKET_PROVER_TIP)
    expect(quote.networkFee).toBe(CUT + WITHDRAW_PROCESSOR_TIP + SWEEP)
    expect(quote.provingFee).toBe(GOLDEN_TICKET_PROVER_TIP)
  })

  it("does not cover when the note is at or below the SIPA burn", () => {
    const slice = registrationSliceGross(0n, SWEEP, CUT)
    const quote = paylinkSignupQuote({
      paylink: slice,
      minimum: 0n,
      fee: SWEEP,
      fundingCut: CUT,
    })
    expect(quote.covers).toBe(false)
  })
})
