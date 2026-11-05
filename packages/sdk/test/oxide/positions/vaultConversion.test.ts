import { describe, expect, it } from "vitest"
import type { PositionFeature } from "@obsidion/core/oxide"
import { VAULT_CONVERSIONS } from "../../../src/oxide/positions/conversions/index.js"
import {
  bindVaultConversion,
  vaultConversions,
} from "../../../src/oxide/positions/vaultConversion.js"
import { UnsupportedVaultPositionError } from "../../../src/oxide/positions/vaultDeployment.js"
import { DAI, FEATURE, SKY_CONVERTER_ADAPTER, USDS, converterChain } from "./vaultFixtures.js"

const position = (conversion: PositionFeature["conversion"]) =>
  ({ id: "fea-vault-a", conversion } as PositionFeature)

const bind = (conversion: PositionFeature["conversion"], feature = FEATURE, dai = DAI) =>
  bindVaultConversion(VAULT_CONVERSIONS, converterChain(dai), {
    chainId: 1n,
    feature,
    position: position(conversion),
  })

const shape = (steps: { adapter: string; fn: string; in: string; out: string }[]) =>
  steps.map((step) => [step.adapter, step.fn, step.in, step.out])

describe("bindVaultConversion", () => {
  it("binds no conversion to no steps, at par", async () => {
    const none = await bind("None")
    expect([none.steps("in", 5n), none.steps("out", 5n)]).toEqual([[], []])
    expect(await none.quote("in", 5n)).toEqual({ out: 5n, fee: 0n, minOut: 5n })
  })

  it("binds DaiUsds to the feature's converter, both ways, at par", async () => {
    const { steps, quote } = await bind("DaiUsds")
    expect({ in: shape(steps("in", 5n)), out: shape(steps("out", 5n)) }).toEqual({
      in: [[SKY_CONVERTER_ADAPTER, "daiToUsds", DAI, USDS]],
      out: [[SKY_CONVERTER_ADAPTER, "usdsToDai", USDS, DAI]],
    })
    expect(await quote("out", 5n)).toEqual({ out: 5n, fee: 0n, minOut: 5n })
  })

  it("refuses a conversion with no implementation, or whose adapter the feature lacks", async () => {
    const adapters = {
      erc4626: FEATURE.adapters.erc4626,
      portalDeposit: FEATURE.adapters.portalDeposit,
    }
    const none = bindVaultConversion(vaultConversions(), converterChain(), {
      chainId: 1n,
      feature: FEATURE,
      position: position("None"),
    })
    for (const [refused, reason] of [
      [none, "conversion None has no route"],
      [bind("UniswapV3"), "names no priceFeed"],
      [bind("DaiUsds", { ...FEATURE, adapters }), "has no skyConverter adapter"],
    ] as const) {
      await expect(refused).rejects.toThrow(UnsupportedVaultPositionError)
      await expect(refused).rejects.toThrow(reason)
    }
  })
})
