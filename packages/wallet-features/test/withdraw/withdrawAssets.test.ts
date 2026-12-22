/**
 * Each non-DAI route is gated on what the manifest publishes: all of them run on the deployment's
 * `MultiStepExecutor`, and USDC and USDT only for mainnet DAI on mainnet. The gates fail closed
 * rather than offer a route that would strand the DAI. A bearer cash-out gets no ETH, whatever the
 * manifest publishes.
 */
import { describe, expect, it } from "vitest"
import { withdrawalReceiveAssets } from "../../src/withdraw/withdrawAssets"

const ids = (
  tuple: Parameters<typeof withdrawalReceiveAssets>[0],
  options?: Parameters<typeof withdrawalReceiveAssets>[1],
) => withdrawalReceiveAssets(tuple, options).map((option) => option.id)

const MAINNET_DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const EXECUTOR = `0x${"5c".repeat(20)}`

/** Mainnet's DAI, on a deployment whose executor has the adapters of `kinds`. */
const deployment = (...kinds: string[]) => ({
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
const SWAPPING = deployment("makerPsm", "curve", "uniswapV3", "weth")

describe("withdrawalReceiveAssets", () => {
  it("offers DAI only without an ETH payout or an executor that swaps", () => {
    expect(ids({})).toEqual(["DAI"])
  })

  it("offers USDC and USDT only where the executor runs every swap, for mainnet DAI on mainnet", () => {
    expect(ids(SWAPPING)).toEqual(["DAI", "USDC", "USDT"])
    expect(ids(deployment("makerPsm", "uniswapV3", "weth"))).toEqual(["DAI"])
    expect(ids({ ...SWAPPING, token: `0x${"33".repeat(20)}` })).toEqual(["DAI"])
    // A mainnet fork runs mainnet's DAI on its own chain, where nothing offers the swaps.
    expect(ids({ ...SWAPPING, chainId: "31337" })).toEqual(["DAI"])
  })

  it("offers ETH only where the deployment pays it out", () => {
    expect(ids({ token: MAINNET_DAI }, { ethPayout: true })).toEqual(["DAI", "ETH"])
    expect(ids({ token: MAINNET_DAI }, { ethPayout: false })).toEqual(["DAI"])
  })

  it("offers a bearer cash-out no ETH, and keeps its stablecoins", () => {
    expect(ids(SWAPPING, { bearer: true, ethPayout: true })).toEqual(["DAI", "USDC", "USDT"])
    expect(ids(SWAPPING, { ethPayout: true })).toEqual(["DAI", "USDC", "USDT", "ETH"])
  })
})
