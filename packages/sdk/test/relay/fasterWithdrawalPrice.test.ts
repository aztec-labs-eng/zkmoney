import { feeAssetToEth } from "@aztec-relay/relay-lib"
import { describe, expect, it } from "vitest"
import { priceFasterWithdrawal } from "../../src/relay/fasterWithdrawalPrice.js"
import { priceLatencyTip } from "../../src/relay/relayQuote.js"

const GWEI = 10n ** 9n
const FEES = { baseFee: 9n * GWEI, priorityFee: GWEI }
const USD_PER_ETH = 2_500n * 10n ** 8n
const cents = (n: bigint) => n * 10n ** 16n

describe("priceFasterWithdrawal", () => {
  it.each([
    // 1.5M of gas, 37k for the checkpoint and a 220k claim, at 10 gwei plus half: $65.8875.
    { checkpoints: 1n, price: cents(6_589n) },
    // 703k of gas more: $92.25.
    { checkpoints: 20n, price: cents(9_225n) },
  ])("prices a proof of $checkpoints checkpoints, up to a whole cent", ({ checkpoints, price }) => {
    expect(priceFasterWithdrawal(FEES, checkpoints, USD_PER_ETH)).toBe(price)
  })

  it("charges the user the dollars that the latency tip pays the prover", () => {
    const ethPerFeeAsset = 5_000_000n
    const tip = priceLatencyTip({ ...FEES, claimBaseFee: GWEI, ethPerFeeAsset }, 20n)
    const tipUsd = (feeAssetToEth(tip, ethPerFeeAsset) * USD_PER_ETH) / 10n ** 8n
    expect(priceFasterWithdrawal(FEES, 20n, USD_PER_ETH)).toBe(tipUsd)
  })
})
