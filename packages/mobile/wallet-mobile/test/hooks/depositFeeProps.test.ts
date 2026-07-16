import { describe, expect, it } from "vitest"
import { Network, tokenDecimalsForNetwork } from "@obsidion/core/constants"

import { depositFeeProps } from "../../src/hooks/depositFeeProps"

// The entry screens push the fee into SwiftUI as a decimal display string; the
// SwiftUI net math is exercised in PreviewApp. This pins the base-unit → string
// mapping the hooks feed it, against the real resolved mobile decimals.
describe("depositFeeProps", () => {
  const DECIMALS = tokenDecimalsForNetwork(Network.TESTNET)

  it("formats the flat $0.25 fee floor to an exact decimal string", () => {
    expect(depositFeeProps(250000000000000000n, DECIMALS)).toEqual({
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
