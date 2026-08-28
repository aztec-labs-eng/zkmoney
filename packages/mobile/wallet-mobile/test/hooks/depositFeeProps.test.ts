import { describe, expect, it } from "vitest"
import {
  FEE_JUICE_FUNDING_FEE,
  Network,
  quotedDepositFee,
  tokenDecimalsForNetwork,
} from "@obsidion/core/constants"

import { depositFeeProps } from "../../src/hooks/depositFeeProps"

// The entry screens push the fee into SwiftUI as a decimal display string; the
// SwiftUI net math is exercised in PreviewApp. This pins the base-unit → string
// mapping the hooks feed it, against the real resolved mobile decimals.
describe("depositFeeProps", () => {
  const DECIMALS = tokenDecimalsForNetwork(Network.TESTNET)

  const RELAYER_FEE = 250000000000000000n

  // One number covering both halves — the screens never show the split.
  it("formats the quoted fee to an exact decimal string", () => {
    const quoted = quotedDepositFee(RELAYER_FEE, Network.TESTNET)
    expect(quoted).toBe(RELAYER_FEE + FEE_JUICE_FUNDING_FEE)
    expect(depositFeeProps(quoted, DECIMALS)).toEqual({ depositFee: "0.5", feeReady: true })
  })

  // Sandbox's FPC is locally funded with nothing to reimburse, so quoting the fee-juice half
  // there would charge for something that never happens.
  it("quotes the relayer half alone on sandbox", () => {
    expect(quotedDepositFee(RELAYER_FEE, Network.SANDBOX)).toBe(RELAYER_FEE)
    expect(depositFeeProps(quotedDepositFee(RELAYER_FEE, Network.SANDBOX), DECIMALS)).toEqual({
      depositFee: "0.25",
      feeReady: true,
    })
  })

  it("formats a whole-unit fee exactly", () => {
    expect(depositFeeProps(10n ** 18n, DECIMALS)).toEqual({ depositFee: "1", feeReady: true })
  })

  it("hides the fee (empty string, not ready) when the floor is unknown", () => {
    expect(depositFeeProps(null, DECIMALS)).toEqual({ depositFee: "", feeReady: false })
  })
})
