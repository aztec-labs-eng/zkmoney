/**
 * The swap routes are gated on the manifest publishing BOTH the factory and the relayer tip.
 * Offering a swap route without a tip would park the user's DAI in an escrow no relayer will ever
 * deploy, so the gate has to fail closed rather than degrade.
 */
import { describe, expect, it } from "vitest"
import { withdrawalReceiveAssets } from "../src/features/withdraw/withdrawAssets"

const FACTORY = `0x${"fa".repeat(20)}`
const TIP = (5n * 10n ** 18n).toString()

const ids = (tuple: Parameters<typeof withdrawalReceiveAssets>[0]) =>
  withdrawalReceiveAssets(tuple).map((option) => option.id)

describe("withdrawalReceiveAssets", () => {
  it("offers every route when the manifest publishes the factory and the tip", () => {
    expect(ids({ swapEscrowFactory: FACTORY, swapRelayerTip: TIP })).toEqual([
      "DAI",
      "USDC",
      "USDT",
      "ETH",
    ])
  })

  it("offers DAI only when either half is missing", () => {
    expect(ids({})).toEqual(["DAI"])
    expect(ids({ swapEscrowFactory: FACTORY })).toEqual(["DAI"])
    expect(ids({ swapRelayerTip: TIP })).toEqual(["DAI"])
  })
})
