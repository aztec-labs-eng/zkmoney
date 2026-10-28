import { parseUnits } from "viem"
import { describe, expect, it } from "vitest"
import { tokenAmountLabel } from "../../../../src/features/deposit/AddressLimits"
import { formatTokenAmount } from "../../../../src/features/onboarding/steps/DepositTermsRows"
import {
  belowTicketThresholdCopy,
  ticketThresholdLabel,
} from "../../../../src/features/paylink/ticketThreshold"

const dai = (v: string) => parseUnits(v, 18)

describe("token amount labels", () => {
  it("floors a maximum or a seen balance to the cent", () => {
    expect(tokenAmountLabel(dai("2499.659999"), 18, "DAI")).toBe("2,499.65 DAI")
    expect(tokenAmountLabel(parseUnits("50", 6), 6, "USDC")).toBe("50 USDC")
    expect(tokenAmountLabel(0n, 18, "TEST")).toBe("0 TEST")
  })

  it("shows a stablecoin amount to the cent", () => {
    expect(formatTokenAmount(dai("20.004"), 18, "DAI")).toBe("20 DAI")
    expect(formatTokenAmount(dai("0.613"), 18, "DAI")).toBe("0.61 DAI")
    expect(formatTokenAmount(dai("1234.5"), 18, "DAI")).toBe("1,234.50 DAI")
  })

  it("names the ticket minimum in dollars", () => {
    expect(belowTicketThresholdCopy(ticketThresholdLabel(dai("25").toString(), 18))).toBe(
      "This payment is below the $25 minimum for a new account.",
    )
    expect(ticketThresholdLabel(dai("4.5").toString(), 18)).toBe("$4.50")
  })
})
