/**
 * The swap routes are gated on the manifest publishing the escrow factory. Without it there is no
 * counterfactual escrow to burn to, so the gate has to fail closed rather than offer a route that
 * would strand the user's DAI.
 */
import { describe, expect, it } from "vitest"
import {
  withdrawalNetworkLabel,
  withdrawalReceiveAssets,
} from "../../../src/features/withdraw/withdrawAssets"

const ids = (tuple: Parameters<typeof withdrawalReceiveAssets>[0]) =>
  withdrawalReceiveAssets(tuple).map((option) => option.id)

describe("withdrawalReceiveAssets", () => {
  it("offers DAI only without a factory", () => {
    expect(ids({})).toEqual(["DAI"])
    expect(ids({ swapEscrowFactoryV2: undefined })).toEqual(["DAI"])
  })
})

describe("withdrawalNetworkLabel", () => {
  it("names native ETH's network apart from every ERC20's", () => {
    const erc20 = withdrawalNetworkLabel("DAI")
    expect(withdrawalNetworkLabel("USDC")).toBe(erc20)
    expect(withdrawalNetworkLabel(undefined)).toBe(erc20)
    expect(withdrawalNetworkLabel("ETH")).not.toBe(erc20)
  })
})
