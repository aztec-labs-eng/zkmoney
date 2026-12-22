/**
 * Each non-DAI route is gated on what the manifest publishes. USDC and USDT come out of the stablecoin withdrawal
 * executor, which swaps only on a deployment paying mainnet DAI; ETH needs the escrow factory, without which there is
 * no counterfactual escrow to burn to. Both gates fail closed rather than offer a route that would strand the DAI. A
 * bearer cash-out gets no ETH, whatever the manifest publishes.
 */
import { describe, expect, it } from "vitest"
import { withdrawalReceiveAssets } from "../../src/withdraw/withdrawAssets"

const ids = (
  tuple: Parameters<typeof withdrawalReceiveAssets>[0],
  options?: Parameters<typeof withdrawalReceiveAssets>[1],
) => withdrawalReceiveAssets(tuple, options).map((option) => option.id)

const MAINNET_DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const EXECUTOR = `0x${"5c".repeat(20)}`

describe("withdrawalReceiveAssets", () => {
  it("offers DAI only without a factory or a swapping stablecoin executor", () => {
    expect(ids({})).toEqual(["DAI"])
    expect(ids({ swapEscrowFactoryV2: undefined })).toEqual(["DAI"])
  })

  it("offers USDC and USDT only where the stablecoin executor pays mainnet DAI", () => {
    expect(ids({ stablecoinWithdrawalExecutor: EXECUTOR, token: MAINNET_DAI })).toEqual([
      "DAI",
      "USDC",
      "USDT",
    ])
    expect(ids({ stablecoinWithdrawalExecutor: EXECUTOR, token: `0x${"33".repeat(20)}` })).toEqual([
      "DAI",
    ])
    expect(ids({ token: MAINNET_DAI, swapEscrowFactoryV2: `0x${"55".repeat(20)}` })).toEqual([
      "DAI",
      "ETH",
    ])
  })

  it("offers a bearer cash-out no ETH, and keeps its stablecoins", () => {
    const tuple = {
      stablecoinWithdrawalExecutor: EXECUTOR,
      token: MAINNET_DAI,
      swapEscrowFactoryV2: `0x${"55".repeat(20)}`,
    }
    expect(ids(tuple, { bearer: true })).toEqual(["DAI", "USDC", "USDT"])
    expect(ids(tuple)).toEqual(["DAI", "USDC", "USDT", "ETH"])
  })
})
