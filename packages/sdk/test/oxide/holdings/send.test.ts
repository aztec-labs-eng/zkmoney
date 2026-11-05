import type { SpotFeature, SpotPair } from "@obsidion/core/oxide"
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import { sendPath, sendRoute } from "../../../src/oxide/holdings/send.js"
import {
  ETH_HOLDING,
  FEATURE,
  UNISWAP_V3_ADAPTER,
  USDC,
  WETH,
  WETH_TOKEN,
  psmChain,
} from "./holdingFixtures.js"

const WBTC = getAddress("0x00000000000000000000000000000000000000b7")
const WETH_ADAPTER = getAddress("0x00000000000000000000000000000000000000a6")
const RECIPIENT = getAddress("0x00000000000000000000000000000000000005a1")
const WITH_WETH = { ...FEATURE, adapters: { ...FEATURE.adapters, weth: WETH_ADAPTER } }

const btc = (pair: SpotPair): SpotFeature => ({
  ...ETH_HOLDING,
  id: "fea-token-wbtc",
  held: { ...ETH_HOLDING.held, underlying: WBTC },
  pair: { path: "3000", ...pair },
})

describe("sendPath", () => {
  it("takes a pool either row's direct pairs name", async () => {
    const direct = { tokenIn: WETH, hops: [{ fee: 500, tokenOut: WBTC }] }
    expect(await sendPath(psmChain(), ETH_HOLDING, btc({ direct: `${WETH}:500` }))).toEqual(direct)
    const fromPairs = {
      ...ETH_HOLDING,
      pair: { ...ETH_HOLDING.pair, direct: `${USDC}:100,${WBTC}:500` },
    }
    expect(await sendPath(psmChain(), fromPairs, btc({}))).toEqual(direct)
  })

  it("goes through USDC along both rows' paths without one", async () => {
    expect(await sendPath(psmChain(), ETH_HOLDING, btc({}))).toEqual({
      tokenIn: WETH,
      hops: [
        { fee: 500, tokenOut: USDC },
        { fee: 3000, tokenOut: WBTC },
      ],
    })
    await expect(sendPath(psmChain(), ETH_HOLDING, btc({ path: undefined }))).rejects.toThrow(
      /no pool joins/,
    )
  })
})

describe("sendRoute", () => {
  const route = (terms: Partial<Parameters<typeof sendRoute>[2]>) =>
    sendRoute(WETH_TOKEN, WITH_WETH, {
      target: { holding: ETH_HOLDING, native: false },
      recipient: RECIPIENT,
      minOut: 0n,
      ...terms,
    })
  const path = { tokenIn: WETH, hops: [{ fee: 500, tokenOut: WBTC }] } as const

  it("swaps to the target's token and pays the recipient", () => {
    const swap = route({ target: { holding: btc({}), native: false }, path, minOut: 28_000n })
    expect(swap.calls).toEqual([{ target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" }])
    expect(swap.route.remainderRecipient).toBe(UNISWAP_V3_ADAPTER)
  })

  it("unwraps the wrapped native token, and pays a token as it is", () => {
    const native = route({ target: { holding: ETH_HOLDING, native: true } })
    expect(native.calls).toEqual([{ target: WETH_ADAPTER, call: "unwrapWeth" }])
    const plain = route({})
    expect(plain.calls).toEqual([])
    expect(plain.route.remainderRecipient).toBe(RECIPIENT)
  })
})
