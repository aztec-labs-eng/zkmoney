import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { UniswapV3AdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import type { Step } from "@oxide/l1-contracts/multi_step/index.js"
import type { SwapHop } from "@obsidion/core/oxide"
import { concatHex, decodeFunctionData, getAddress, numberToHex } from "viem"
import type { Address, Hex, PublicClient } from "viem"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { PSM_MAINNET } from "../../../src/oxide/holdings/conversions/psm.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { MOVE_RECOVERY_CHUNKS, buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI,
  ETH_USD_FEED,
  MAKER_PSM_ADAPTER,
  PORTAL_DEPOSIT_ADAPTER,
  UNISWAP_V3_ADAPTER,
  USDC,
  WETH,
  spotHolding,
} from "./holdingFixtures.js"

/** Eight decimals. */
const WBTC = getAddress("0x2260fac5e5542a773aa44fbcfedf7c193bc2c599")
const PSM = getAddress(PSM_MAINNET.litePsm)
const NOW = 1_800_000_000n
const BALANCE_SLOT = 0n
const USDC_SCALE = 10n ** 12n
const WBTC_UNIT = 10n ** 8n
const DAI_UNIT = 10n ** 18n
// $69,045.37 at the feed's 8 decimals, and per whole WBTC at 18.
const FEED_ANSWER = 6_904_537_000_000n
const USD_PER_WBTC = FEED_ANSWER * 10n ** 10n
const PATH: SwapHop[] = [
  { fee: 500, token: WETH },
  { fee: 500, token: WBTC },
]

const holding = (path: readonly SwapHop[] = PATH) =>
  spotHolding("UniswapV3", WBTC, {
    price: { kind: "chainlink", feed: ETH_USD_FEED },
    path,
    maxSlippageBps: 200,
  })

/**
 * A mainnet with the PSM selling USDC at par, a fresh BTC/USD answer, and pools that pay `poolBps`
 * of the feed's price either way.
 */
function fakeChain(poolBps = 9_985n) {
  const swap = (tokenIn: Address, amount: bigint) => {
    if (tokenIn === DAI) return amount / USDC_SCALE
    const out =
      tokenIn === USDC
        ? (amount * USDC_SCALE * WBTC_UNIT) / USD_PER_WBTC
        : (amount * USD_PER_WBTC) / WBTC_UNIT
    return (out * poolBps) / 10_000n
  }
  const decimals: Record<Address, number> = { [USDC]: 6, [WBTC]: 8, [ETH_USD_FEED]: 8 }
  const client = {
    getChainId: async () => 1,
    getBlock: async () => ({ timestamp: NOW }),
    readContract: async ({ address, functionName, args = [], stateOverride }: never) => {
      if (address === PSM)
        return { dai: DAI, gem: USDC, to18ConversionFactor: USDC_SCALE }[functionName]
      switch (functionName) {
        case "decimals":
          return decimals[address]
        case "latestRoundData":
          return [1n, FEED_ANSWER, 0n, NOW, 1n]
        case "balanceOf": {
          const wanted = mappingSlot((args as [Address])[0], BALANCE_SLOT)
          const diff = (stateOverride as { stateDiff: { slot: Hex; value: Hex }[] }[])?.[0]
            ?.stateDiff
          const hit = diff?.find((entry) => entry.slot === wanted)
          return hit ? BigInt(hit.value) : 0n
        }
        default:
          throw new Error(`unexpected ${functionName} on ${address}`)
      }
    },
    simulateBlocks: async ({ blocks: [block] }: never) => {
      const { calls, stateOverrides } = block as {
        calls: { functionName?: string }[]
        stateOverrides: [{ address: Address; stateDiff: [{ value: Hex }] }]
      }
      const [{ address: tokenIn, stateDiff }] = stateOverrides
      let held = 0n
      return [
        {
          calls: calls.map((call) => {
            if (call.functionName === "balanceOf") return { status: "success", result: held }
            held += swap(tokenIn, BigInt(stateDiff[0].value))
            return { status: "success" }
          }),
        },
      ]
    },
  }
  return client as unknown as PublicClient
}

const bind = (client = fakeChain(), path?: readonly SwapHop[]) =>
  readHoldingRoute(client, HOLDING_ADAPTERS, holding(path))

const shape = (steps: Step[]) => steps.map((step) => [step.adapter, step.fn, step.in, step.out])

const encodedPath = (step: Step) => {
  const { args } = decodeFunctionData({
    abi: UniswapV3AdapterAbi,
    data: step.encode({ amount: 1n, recipient: WETH }),
  })
  return (args[0] as Hex).toLowerCase()
}

const packed = (...parts: (Address | number)[]) =>
  concatHex(
    parts.map((part) => (typeof part === "number" ? numberToHex(part, { size: 3 }) : part)),
  ).toLowerCase()

describe("the UniswapV3 conversion", () => {
  it("buys USDC at the PSM and swaps it along the path moving in, and back through USDC–DAI moving out", async () => {
    const { conversion } = await bind()
    const [, buy] = conversion.steps("in", 1n)
    const [sell] = conversion.steps("out", 1n)
    expect({
      in: shape(conversion.steps("in", 1n)),
      out: shape(conversion.steps("out", 1n)),
      buy: encodedPath(buy!),
      sell: encodedPath(sell!),
      leg: conversion.leg,
    }).toEqual({
      leg: { stable: USDC, path: PATH, adapter: UNISWAP_V3_ADAPTER },
      in: [
        [MAKER_PSM_ADAPTER, "psmBuyGem", DAI, USDC],
        [UNISWAP_V3_ADAPTER, "uniswapV3ExactIn", USDC, WBTC],
      ],
      out: [[UNISWAP_V3_ADAPTER, "uniswapV3ExactIn", WBTC, DAI]],
      buy: packed(USDC, 500, WETH, 500, WBTC),
      sell: packed(WBTC, 500, WETH, 500, USDC, PSM_MAINNET.exitPoolFee, DAI),
    })
  })

  it("quotes each leg from its simulation and floors it at the price less the slippage", async () => {
    const { conversion } = await bind()
    const dai = 10_000n * DAI_UNIT
    const atPrice = (dai * WBTC_UNIT) / USD_PER_WBTC
    const bought = (atPrice * 9_985n) / 10_000n
    expect(await conversion.quote("in", dai)).toEqual({
      out: bought,
      fee: dai - (bought * USD_PER_WBTC) / WBTC_UNIT,
      minOut: (atPrice * 9_800n) / 10_000n,
    })
    const worth = (bought * USD_PER_WBTC) / WBTC_UNIT
    const sold = (worth * 9_985n) / 10_000n
    expect(await conversion.quote("out", bought)).toEqual({
      out: sold,
      fee: bought - (sold * WBTC_UNIT) / USD_PER_WBTC,
      minOut: (worth * 9_800n) / 10_000n,
    })
  })

  it.each(["in", "out"] as const)(
    "refuses a move %s whose pool already pays under the bound, before any burn",
    async (direction) => {
      const { conversion } = await bind(fakeChain(9_700n))
      const amount = direction === "in" ? 10_000n * DAI_UNIT : WBTC_UNIT
      await expect(conversion.quote(direction, amount)).rejects.toMatchObject({
        code: "move.poolOffPrice",
        data: { quoted: expect.any(String), bound: expect.any(String) },
      })
    },
  )

  it("refuses a path that does not pay the held token", async () => {
    await expect(bind(fakeChain(), [{ fee: 500, token: WETH }])).rejects.toMatchObject({
      code: "move.routeMismatch",
    })
  })

  it.each(["in", "out"] as const)(
    "builds a move %s along the longest path within the recovery chunk budget",
    async (direction) => {
      const longest: SwapHop[] = [
        { fee: 500, token: WETH },
        { fee: 3000, token: DAI },
        { fee: 100, token: USDC },
        { fee: 500, token: WBTC },
      ]
      const built = buildMove(await bind(fakeChain(), longest), {
        direction,
        minOut: 1n,
        conversionMinOut: 1n,
        recipientCommitment: `0x${"01".repeat(32)}`,
        from: AztecAddress.fromNumberUnsafe(2),
        amount: DAI_UNIT,
        proverTip: 0n,
        relayerTip: 1n,
        recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` },
        recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: `0x${"aa".repeat(32)}` } }),
      })
      expect(built.recoveryChunks).toBeLessThanOrEqual(MOVE_RECOVERY_CHUNKS)
      expect(built.calls.at(-1)).toEqual({ target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" })
    },
  )
})
