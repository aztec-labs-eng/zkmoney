import type { PositionFeature } from "@obsidion/core/oxide"
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import { sendPath, sendRoute } from "../../../src/oxide/positions/positionSend.js"
import {
  ETH_POSITION,
  FEATURE,
  UNISWAP_V3_ADAPTER,
  USDC,
  WETH,
  WETH_TOKEN,
  psmChain,
} from "./vaultFixtures.js"

const WBTC = getAddress("0x00000000000000000000000000000000000000b7")
const WETH_ADAPTER = getAddress("0x00000000000000000000000000000000000000a6")
const RECIPIENT = getAddress("0x00000000000000000000000000000000000005a1")
const WITH_WETH = { ...FEATURE, adapters: { ...FEATURE.adapters, weth: WETH_ADAPTER } }

const btc = (variables: Partial<PositionFeature>): PositionFeature => ({
  ...ETH_POSITION,
  id: "fea-token-wbtc",
  position: { ...ETH_POSITION.position, underlying: WBTC },
  path: "3000",
  ...variables,
})

describe("sendPath", () => {
  it("takes a pool either row's pairs names", async () => {
    const direct = { tokenIn: WETH, hops: [{ fee: 500, tokenOut: WBTC }] }
    expect(await sendPath(psmChain(), ETH_POSITION, btc({ pairs: `${WETH}:500` }))).toEqual(direct)
    const fromPairs = { ...ETH_POSITION, pairs: `${USDC}:100,${WBTC}:500` }
    expect(await sendPath(psmChain(), fromPairs, btc({}))).toEqual(direct)
  })

  it("goes through USDC along both rows' paths without one", async () => {
    expect(await sendPath(psmChain(), ETH_POSITION, btc({}))).toEqual({
      tokenIn: WETH,
      hops: [
        { fee: 500, tokenOut: USDC },
        { fee: 3000, tokenOut: WBTC },
      ],
    })
    await expect(sendPath(psmChain(), ETH_POSITION, btc({ path: undefined }))).rejects.toThrow(
      /no pool joins/,
    )
  })
})

describe("sendRoute", () => {
  const route = (terms: Partial<Parameters<typeof sendRoute>[2]>) =>
    sendRoute(WETH_TOKEN, WITH_WETH, {
      target: { position: ETH_POSITION, native: false },
      recipient: RECIPIENT,
      minOut: 0n,
      ...terms,
    })
  const path = { tokenIn: WETH, hops: [{ fee: 500, tokenOut: WBTC }] } as const

  it("swaps to the target's token and pays the recipient", () => {
    const swap = route({ target: { position: btc({}), native: false }, path, minOut: 28_000n })
    expect(swap.calls).toEqual([{ target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" }])
    expect(swap.route.remainderRecipient).toBe(UNISWAP_V3_ADAPTER)
  })

  it("unwraps the wrapped native token, and pays a token as it is", () => {
    const native = route({ target: { position: ETH_POSITION, native: true } })
    expect(native.calls).toEqual([{ target: WETH_ADAPTER, call: "unwrapWeth" }])
    const plain = route({})
    expect(plain.calls).toEqual([])
    expect(plain.route.remainderRecipient).toBe(RECIPIENT)
  })
})
