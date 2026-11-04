import { describe, expect, it } from "vitest"
import type { PublicClient } from "viem"
import { EXIT_BUFFER_BPS, psmConversion } from "../../../src/oxide/positions/conversions/psm.js"
import {
  DAI,
  FEATURE,
  MAKER_PSM_ADAPTER,
  POSITION,
  UNISWAP_V3_ADAPTER,
  USDC,
  USDC_SCALE,
  converterChain,
  psmChain,
} from "./vaultFixtures.js"

const ONE_DAI = 10n ** 18n
const ONE_USDC = 10n ** 6n

const bind = (chain: PublicClient = psmChain(), feature = FEATURE) =>
  psmConversion.bind(chain, feature, 1n, POSITION)

describe("psmConversion", () => {
  it("buys USDC from the PSM moving in, and swaps it back moving out", async () => {
    const { steps } = await bind()
    const shape = (direction: "in" | "out") =>
      steps(direction, 7n).map((s) => [s.adapter, s.fn, s.in, s.out, s.minOut])
    expect(shape("in")).toEqual([[MAKER_PSM_ADAPTER, "psmBuyGem", DAI, USDC, 7n]])
    expect(shape("out")).toEqual([[UNISWAP_V3_ADAPTER, "uniswapV3ExactIn", USDC, DAI, 7n]])
  })

  it("quotes the PSM's exact buy, in six decimals, net of its tout", async () => {
    const free = await bind()
    expect(await free.quote("in", 100n * ONE_DAI)).toEqual({
      out: 100n * ONE_USDC,
      fee: 0n,
      minOut: 100n * ONE_USDC,
    })
    // A 0.1% tout: the PSM keeps a thousandth, and the rest of a USDC unit stays as dust.
    const charged = await bind(psmChain({ tout: ONE_DAI / 1_000n }))
    const out = (100n * ONE_DAI * ONE_DAI) / (USDC_SCALE * (ONE_DAI + ONE_DAI / 1_000n))
    expect(out).toBe(99_900_099n)
    expect(await charged.quote("in", 100n * ONE_DAI)).toEqual({
      out,
      fee: 100n * ONE_DAI - out * USDC_SCALE,
      minOut: out,
    })
  })

  it("quotes the swap back in DAI, with its floor below the quote", async () => {
    const { quote } = await bind(psmChain({ exitRateBps: 9_999n }))
    const out = (100n * ONE_DAI * 9_999n) / 10_000n
    expect(await quote("out", 100n * ONE_USDC)).toEqual({
      out,
      fee: 10_000n,
      minOut: (out * (10_000n - EXIT_BUFFER_BPS)) / 10_000n,
    })
  })

  it("refuses a feature without either adapter, and a chain without the PSM", async () => {
    for (const missing of ["makerPsm", "uniswapV3"]) {
      const adapters = { ...FEATURE.adapters, [missing]: undefined }
      await expect(bind(psmChain(), { ...FEATURE, adapters } as typeof FEATURE)).rejects.toThrow(
        `has no ${missing} adapter`,
      )
    }
    await expect(bind(converterChain())).rejects.toThrow("unexpected read")
  })
})
