import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import {
  depositTokenOptions,
  MAINNET_SWAP_TOKENS,
  normalizeToFeeUnits,
} from "../src/features/deposit/depositTokens"

const DAI = { address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", symbol: "DAI", decimals: 18 } as const

describe("depositTokenOptions", () => {
  it("offers the swap route only on mainnet — anywhere else the pool hard-reverts on it", () => {
    expect(depositTokenOptions(1, DAI)).toEqual([DAI, ...MAINNET_SWAP_TOKENS])
    for (const chainId of [31337, 11155111]) {
      expect(depositTokenOptions(chainId, DAI)).toEqual([DAI])
    }
  })

  it("puts the manifest token first — the picker's default", () => {
    expect(depositTokenOptions(1, DAI)[0]).toEqual(DAI)
  })
})

describe("normalizeToFeeUnits", () => {
  const FEE = parseUnits("0.25", 18) // DepositFeeStore's 18-dec DAI fee

  it("scales a 6-dec stable amount so the fee-floor comparison is honest", () => {
    // 10 USDC must clear a 0.25 DAI fee; raw units would falsely reject it.
    const tenUsdc = parseUnits("10", 6)
    expect(tenUsdc <= FEE).toBe(true) // the bug being prevented
    expect(normalizeToFeeUnits(tenUsdc, 6, 18) > FEE).toBe(true)
    // At or below the floor still fails.
    expect(normalizeToFeeUnits(parseUnits("0.25", 6), 6, 18) > FEE).toBe(false)
  })

  it("is the identity when decimals already match", () => {
    expect(normalizeToFeeUnits(123n, 18, 18)).toBe(123n)
  })
})
