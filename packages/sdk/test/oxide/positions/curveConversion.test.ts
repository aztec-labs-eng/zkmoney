import { describe, expect, it } from "vitest"
import type { PublicClient } from "viem"
import {
  CURVE_BUFFER_BPS,
  curveConversion,
} from "../../../src/oxide/positions/conversions/curve.js"
import {
  CURVE_ADAPTER,
  CURVE_POOL,
  CURVE_POSITION,
  DAI,
  FEATURE,
  POOL_COIN,
  POOL_COIN_SCALE,
  curveChain,
} from "./vaultFixtures.js"

const ONE_DAI = 10n ** 18n
const ONE_POOL_COIN = 10n ** 6n
const buffered = (out: bigint) => (out * (10_000n - CURVE_BUFFER_BPS)) / 10_000n

const bind = (chain: PublicClient = curveChain(), position = CURVE_POSITION, feature = FEATURE) =>
  curveConversion.bind(chain, feature, 1n, position)

describe("curveConversion", () => {
  it("exchanges Main's token for the vault's asset through the feature's pool, and back", async () => {
    const { steps } = await bind()
    const shape = (direction: "in" | "out") =>
      steps(direction, 7n).map((s) => [s.adapter, s.fn, s.in, s.out, s.minOut])
    expect(shape("in")).toEqual([[CURVE_ADAPTER, "curveExchange", DAI, POOL_COIN, 7n]])
    expect(shape("out")).toEqual([[CURVE_ADAPTER, "curveExchange", POOL_COIN, DAI, 7n]])
  })

  it("quotes the pool's get_dy across six and eighteen decimals, buffered below", async () => {
    const { quote } = await bind(curveChain({ rateBps: 9_990n }))
    const coin = (100n * ONE_POOL_COIN * 9_990n) / 10_000n
    expect(await quote("in", 100n * ONE_DAI)).toEqual({
      out: coin,
      fee: 100n * ONE_DAI - coin * POOL_COIN_SCALE,
      minOut: buffered(coin),
    })
    const dai = (100n * ONE_DAI * 9_990n) / 10_000n
    expect(await quote("out", 100n * ONE_POOL_COIN)).toEqual({
      out: dai,
      fee: 100n * ONE_POOL_COIN - dai / POOL_COIN_SCALE,
      minOut: buffered(dai),
    })
  })

  it("refuses a feature without its adapter or pool, and a vault whose asset the pool lacks", async () => {
    const adapters = { ...FEATURE.adapters, curve: undefined }
    const noAdapter = { ...FEATURE, adapters } as unknown as typeof FEATURE
    await expect(bind(curveChain(), CURVE_POSITION, noAdapter)).rejects.toThrow(
      "has no curve adapter",
    )
    await expect(bind(curveChain(), { ...CURVE_POSITION, curvePool: undefined })).rejects.toThrow(
      "names no curvePool",
    )
    const stranger = "0x00000000000000000000000000000000000005e1"
    await expect(bind(curveChain({ asset: stranger }))).rejects.toThrow(
      `is not a coin of the Curve pool ${CURVE_POOL}`,
    )
  })
})
