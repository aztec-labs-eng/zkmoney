/**
 * Each non-DAI route is gated on what the manifest publishes. USDC and USDT come out of the stablecoin withdrawal
 * executor, which swaps only on a deployment paying mainnet DAI; ETH comes out of the executor, which serves only the
 * pinned deployment. Both gates fail closed rather than offer a route that would strand the DAI. A bearer cash-out gets
 * no ETH, whatever the manifest publishes.
 */
import { describe, expect, it } from "vitest"
import { withdrawalReceiveAssets } from "../../src/withdraw/withdrawAssets"

const ids = (
  tuple: Parameters<typeof withdrawalReceiveAssets>[0],
  options?: Parameters<typeof withdrawalReceiveAssets>[1],
) => withdrawalReceiveAssets(tuple, options).map((option) => option.id)

const MAINNET_DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const EXECUTOR = `0x${"5c".repeat(20)}`
const PINNED = { portal: `0x${"70".repeat(20)}` }

describe("withdrawalReceiveAssets", () => {
  it("offers DAI only without the pinned deployment or a swapping stablecoin executor", () => {
    expect(ids({})).toEqual(["DAI"])
    expect(ids(PINNED)).toEqual(["DAI"])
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
  })

  it("offers ETH on the pinned deployment only", () => {
    expect(ids({ ...PINNED, token: MAINNET_DAI }, { pinned: PINNED })).toEqual(["DAI", "ETH"])
    const historic = { portal: `0x${"0e".repeat(20)}`, token: MAINNET_DAI }
    expect(ids(historic, { pinned: PINNED })).toEqual(["DAI"])
  })

  it("offers a bearer cash-out no ETH, and keeps its stablecoins", () => {
    const tuple = { ...PINNED, stablecoinWithdrawalExecutor: EXECUTOR, token: MAINNET_DAI }
    expect(ids(tuple, { bearer: true, pinned: PINNED })).toEqual(["DAI", "USDC", "USDT"])
    expect(ids(tuple, { pinned: PINNED })).toEqual(["DAI", "USDC", "USDT", "ETH"])
  })
})
