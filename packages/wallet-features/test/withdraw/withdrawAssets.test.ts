/**
 * Each non-DAI route is gated on what the manifest publishes. USDC and USDT come out of the `MultiStepExecutor` or the
 * stablecoin withdrawal executor, which swap only on a deployment paying mainnet DAI on mainnet; ETH comes out of a deployment whose executor
 * runs the swap. Both gates fail closed rather than offer a route that would strand the DAI. A bearer cash-out gets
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

describe("withdrawalReceiveAssets", () => {
  it("offers DAI only without an ETH payout or a swapping stablecoin executor", () => {
    expect(ids({})).toEqual(["DAI"])
  })

  it("offers USDC and USDT only where the stablecoin executor pays mainnet DAI on mainnet", () => {
    const swapping = { stablecoinWithdrawalExecutor: EXECUTOR, token: MAINNET_DAI, chainId: "1" }
    expect(ids(swapping)).toEqual(["DAI", "USDC", "USDT"])
    expect(ids({ ...swapping, token: `0x${"33".repeat(20)}` })).toEqual(["DAI"])
    // A mainnet fork runs mainnet's DAI on its own chain, where the executor refuses to swap.
    expect(ids({ ...swapping, chainId: "31337" })).toEqual(["DAI"])
  })

  it("offers USDC and USDT where the MultiStepExecutor alone runs every swap", () => {
    const multiStep = (kinds: string[]) => ({
      token: MAINNET_DAI,
      chainId: "1",
      features: [
        {
          id: "fea-multistep",
          project: "multistep",
          bridges: {},
          contracts: Object.fromEntries(
            ["multiStepExecutor", ...kinds.map((kind) => `${kind}Adapter`)].map((name) => [
              name,
              EXECUTOR,
            ]),
          ),
          variables: {},
        },
      ],
    })
    expect(ids(multiStep(["makerPsm", "curve", "uniswapV3", "weth"]))).toEqual([
      "DAI",
      "USDC",
      "USDT",
    ])
    expect(ids(multiStep(["makerPsm", "uniswapV3", "weth"]))).toEqual(["DAI"])
  })

  it("offers ETH only where the deployment pays it out", () => {
    expect(ids({ token: MAINNET_DAI }, { ethPayout: true })).toEqual(["DAI", "ETH"])
    expect(ids({ token: MAINNET_DAI }, { ethPayout: false })).toEqual(["DAI"])
  })

  it("offers a bearer cash-out no ETH, and keeps its stablecoins", () => {
    const tuple = {
      stablecoinWithdrawalExecutor: EXECUTOR,
      token: MAINNET_DAI,
      chainId: "1",
    }
    expect(ids(tuple, { bearer: true, ethPayout: true })).toEqual(["DAI", "USDC", "USDT"])
    expect(ids(tuple, { ethPayout: true })).toEqual(["DAI", "USDC", "USDT", "ETH"])
  })
})
