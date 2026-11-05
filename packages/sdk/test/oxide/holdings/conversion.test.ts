import { describe, expect, it } from "vitest"
import type { HoldingFeature } from "@obsidion/core/oxide"
import { CONVERSION_ADAPTERS } from "../../../src/oxide/holdings/conversions/index.js"
import {
  bindConversion,
  conversionAdapters,
} from "../../../src/oxide/holdings/conversion.js"
import { UnsupportedHoldingError } from "../../../src/oxide/holdings/holdingDeployment.js"
import { DAI, FEATURE, SKY_CONVERTER_ADAPTER, USDS, converterChain } from "./holdingFixtures.js"

const holding = (conversion: HoldingFeature["conversion"]) =>
  ({ id: "fea-vault-a", kind: "yield", conversion } as HoldingFeature)

const bind = (conversion: HoldingFeature["conversion"], feature = FEATURE, dai = DAI) =>
  bindConversion(CONVERSION_ADAPTERS, converterChain(dai), {
    chainId: 1n,
    feature,
    holding: holding(conversion),
  })

const shape = (steps: { adapter: string; fn: string; in: string; out: string }[]) =>
  steps.map((step) => [step.adapter, step.fn, step.in, step.out])

describe("bindConversion", () => {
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
    const none = bindConversion(conversionAdapters(), converterChain(), {
      chainId: 1n,
      feature: FEATURE,
      holding: holding("None"),
    })
    for (const [refused, reason] of [
      [none, "conversion None has no route"],
      [bind("UniswapV3"), "converts into a spot holding only"],
      [bind("DaiUsds", { ...FEATURE, adapters }), "has no skyConverter adapter"],
    ] as const) {
      await expect(refused).rejects.toThrow(UnsupportedHoldingError)
      await expect(refused).rejects.toThrow(reason)
    }
  })
})
