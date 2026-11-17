/**
 * The swap routes are gated on the manifest publishing the escrow factory. Without it there is no
 * counterfactual escrow to burn to, so the gate has to fail closed rather than offer a route that
 * would strand the user's DAI.
 */
import { describe, expect, it } from "vitest"
import { offeredWithdrawalAssets, WITHDRAWAL_ASSETS } from "../../src/engine/withdrawAssets"

const FACTORY = `0x${"fa".repeat(20)}`

describe("offeredWithdrawalAssets", () => {
  it.each([
    ["DAI only without a factory", {}, ["DAI"]],
    ["DAI only for an unset factory", { swapEscrowFactoryV2: undefined }, ["DAI"]],
    [
      "every route with a factory",
      { swapEscrowFactoryV2: FACTORY },
      ["DAI", "USDC", "USDT", "ETH"],
    ],
  ] as const)("offers %s", (_, tuple, ids) => {
    expect(offeredWithdrawalAssets(tuple, WITHDRAWAL_ASSETS).map((asset) => asset.id)).toEqual(ids)
  })
})
