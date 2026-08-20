import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import {
  depositTokenOptions,
  MAINNET_DEPOSIT_TOKENS,
  normalizeToFeeUnits,
} from "../src/features/deposit/depositTokens"

const [DAI, USDC, USDT] = MAINNET_DEPOSIT_TOKENS

describe("depositTokenOptions", () => {
  it("offers the mainnet list only on mainnet — anywhere else the pool hard-reverts on it", () => {
    expect(depositTokenOptions(1, DAI)).toEqual([DAI, USDC, USDT])
    for (const chainId of [31337, 11155111]) {
      expect(depositTokenOptions(chainId, DAI)).toEqual([DAI])
    }
  })

  it("puts the manifest token first and dedupes it from the pinned list", () => {
    // The manifest token IS mainnet DAI (case differences must not defeat the dedupe).
    const manifest = { ...DAI, address: DAI.address.toLowerCase() as typeof DAI.address }
    expect(depositTokenOptions(1, manifest)).toEqual([manifest, USDC, USDT])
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
