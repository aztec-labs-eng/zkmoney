import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import {
  FEED_SLIPPAGE_BPS,
  FeedBoundError,
  swapHops,
  uniswapV3Conversion,
} from "../../../src/oxide/positions/conversions/uniswapV3.js"
import {
  DAI,
  ETH_POSITION,
  FEATURE,
  MAKER_PSM_ADAPTER,
  UNISWAP_V3_ADAPTER,
  USDC,
  WETH,
  uniswapChain,
} from "./vaultFixtures.js"

const ONE = 10n ** 18n
const BPS = 10_000n
const floor = (amount: bigint) => (amount * (BPS - FEED_SLIPPAGE_BPS)) / BPS

const bind = (chain = uniswapChain(), position = ETH_POSITION) =>
  uniswapV3Conversion.bind(chain, FEATURE, 1n, position)

describe("uniswapV3Conversion", () => {
  it("buys USDC from the PSM and swaps it to the token moving in, and back to DAI moving out", async () => {
    const { steps } = await bind()
    const shape = (direction: "in" | "out") =>
      steps(direction, 7n).map((s) => [s.adapter, s.fn, s.in, s.out, s.minOut])
    expect(shape("in")).toEqual([
      [MAKER_PSM_ADAPTER, "psmBuyGem", DAI, USDC, 1n],
      [UNISWAP_V3_ADAPTER, "uniswapV3ExactIn", USDC, WETH, 7n],
    ])
    expect(shape("out")).toEqual([[UNISWAP_V3_ADAPTER, "uniswapV3ExactIn", WETH, DAI, 7n]])
  })

  it("bounds each swap at the feed's price less the slippage, and quotes the pool", async () => {
    const { quote } = await bind()
    // 3,000 DAI is one ETH at the feed; the pool pays 99.9% of it.
    const inQuote = await quote("in", 3_000n * ONE)
    expect(inQuote).toEqual({ out: (ONE * 9_990n) / BPS, fee: 3n * ONE, minOut: floor(ONE) })
    const outQuote = await quote("out", ONE)
    expect(outQuote).toEqual({
      out: (3_000n * ONE * 9_990n) / BPS,
      fee: ONE / 1_000n,
      minOut: floor(3_000n * ONE),
    })
  })

  it("prices an eight-decimal token from its own decimals", async () => {
    const { quote } = await bind(uniswapChain({ decimals: 8 }))
    const btc = 10n ** 8n
    expect(await quote("in", 3_000n * ONE)).toEqual({
      out: (btc * 9_990n) / BPS,
      fee: 3n * ONE,
      minOut: floor(btc),
    })
    expect((await quote("out", btc)).minOut).toBe(floor(3_000n * ONE))
  })

  it("swaps along every hop of the path, both ways", async () => {
    const via = "0x0000000000000000000000000000000000000B0B"
    const { steps } = await bind(uniswapChain(), { ...ETH_POSITION, path: `3000:${via}:500` })
    const [, swapIn] = steps("in", 7n)
    const [swapOut] = steps("out", 7n)
    expect([swapIn!.in, swapIn!.out, swapOut!.in, swapOut!.out]).toEqual([USDC, WETH, WETH, DAI])
    expect(swapHops(`3000:${via}:500`, WETH)).toEqual([
      { fee: 3000, tokenOut: getAddress(via) },
      { fee: 500, tokenOut: WETH },
    ])
  })

  it("refuses a quote the pool pays under the feed's bound", async () => {
    const { quote } = await bind(uniswapChain({ poolRateBps: 9_700n }))
    await expect(quote("in", 3_000n * ONE)).rejects.toThrow(FeedBoundError)
    await expect(quote("out", ONE)).rejects.toThrow(FeedBoundError)
  })

  it("refuses a position that names no feed or no path", async () => {
    const unpriced = { ...ETH_POSITION, priceFeed: undefined }
    await expect(bind(uniswapChain(), unpriced)).rejects.toThrow("names no priceFeed")
    const pathless = { ...ETH_POSITION, path: undefined }
    await expect(bind(uniswapChain(), pathless)).rejects.toThrow("names no path")
  })
})
