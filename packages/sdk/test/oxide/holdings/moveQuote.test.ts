import { describe, expect, it } from "vitest"
import { L1_OPERATION_TIP_MARGIN_BPS } from "@obsidion/core/constants"
import { ETH_USD_FEED_DECIMALS, weiToUSD } from "@oxide/oxide-client/eth_usd_price_feed.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  WEI_PER_ETH,
  estimateL1OperationFeeValues,
  gasCostAtQuotePrice,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { parseGwei } from "viem"
import type { Address, PublicClient, StateOverride } from "viem"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import {
  RELEASE_GAS_WITHOUT_ROUTE,
  bufferedMinOut,
  quoteMove,
} from "../../../src/oxide/holdings/moveQuote.js"
import { EXIT_BUFFER_BPS } from "../../../src/oxide/holdings/conversions/psm.js"
import {
  DAI_USDS,
  PSM,
  TOO_LONG,
  USDC,
  USDC_SCALE,
  USDC_VAULT,
  USDS,
  USDS_VAULT,
  routeOf,
} from "./holdingFixtures.js"

const FEED = "0x000000000000000000000000000000000000feed" as Address
const NOW = 1_800_000_000n
const BASE_FEE = parseGwei("10")
const PRIORITY_FEE = parseGwei("1")
const FEES = await estimateL1OperationFeeValues({
  getBlock: async () => ({ baseFeePerGas: BASE_FEE }),
  estimateMaxPriorityFeePerGas: async () => PRIORITY_FEE,
} as unknown as PublicClient)
const ETH_USD = 3000n * 10n ** ETH_USD_FEED_DECIMALS
const ONE = 10n ** 18n
/** Assets per share. */
const RATE = (105n * ONE) / 100n
const BALANCE_SLOT = 2n
/** The simulated `execute`, including its intrinsic gas. */
const SIMULATED_GAS = 400_000n
const ROUTE_GAS = SIMULATED_GAS - 21_000n
const AMOUNT = 1_000n * ONE

/**
 * A vault of `asset` paying `rate` of it per whole share, an ETH/USD feed, and a route that runs in
 * `SIMULATED_GAS`. USDC has six decimals; every other token 18.
 */
function fakeChain({
  maxDeposit = 10n ** 30n,
  maxRedeem = 10n ** 30n,
  reverts = false,
  asset = USDS,
  rate = RATE,
  /** Each block read sees a base fee this much higher, as gas drifts between quotes. */
  baseFeeStep = 0n,
} = {}) {
  let baseFee = BASE_FEE
  const readContract = async ({
    address,
    functionName,
    args = [],
    stateOverride,
  }: {
    address: Address
    functionName: string
    args?: readonly unknown[]
    stateOverride?: StateOverride
  }) => {
    const [arg] = args as [bigint & Address]
    switch (functionName) {
      case "latestRoundData":
        return [0n, ETH_USD, 0n, NOW, 0n]
      case "decimals":
        return address === USDC ? 6 : 18
      case "asset":
        return asset
      case "balanceOf": {
        const wanted = mappingSlot(arg, BALANCE_SLOT)
        const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
        return hit ? BigInt(hit.value) : 0n
      }
      case "maxDeposit":
      case "maxRedeem":
        return functionName === "maxDeposit" ? maxDeposit : maxRedeem
      case "convertToShares":
        return (arg * ONE) / rate
      case "convertToAssets":
        return (arg * rate) / ONE
      default:
        throw new Error(`unexpected read ${functionName}`)
    }
  }
  const simulateBlocks = async () => [
    {
      calls: [
        reverts
          ? { status: "failure", error: new Error("ERC4626Adapter__InsufficientOutput") }
          : { status: "success", gasUsed: SIMULATED_GAS },
      ],
    },
  ]
  return {
    readContract,
    simulateBlocks,
    getBlock: async () => {
      const block = { number: 7n, baseFeePerGas: baseFee, timestamp: NOW }
      baseFee += baseFeeStep
      return block
    },
    estimateMaxPriorityFeePerGas: async () => PRIORITY_FEE,
  } as unknown as PublicClient
}

/** The wallet's tip for the release, paid in a token worth `usdPerToken`. */
function releaseTip(usdPerToken: bigint) {
  const usdPerEth = weiToUSD(WEI_PER_ETH, ETH_USD)
  const tokenWeiPerEth = (usdPerEth * ONE + usdPerToken - 1n) / usdPerToken
  const minPayout = gasCostAtQuotePrice(
    RELEASE_GAS_WITHOUT_ROUTE + ROUTE_GAS + 2n * UINT256_EXTRA_CALLDATA_GAS,
    { number: 7n, baseFeePerGas: BASE_FEE },
    FEES,
    tokenWeiPerEth,
  )
  return (minPayout * L1_OPERATION_TIP_MARGIN_BPS + 9_999n) / 10_000n
}

const quote = (
  client: PublicClient,
  direction: "in" | "out",
  overrides: { amount?: bigint; proverTip?: bigint; bufferBps?: bigint; tipsOnTop?: boolean } = {},
) =>
  quoteMove(client, routeOf(USDS_VAULT, DAI_USDS, client), {
    direction,
    amount: AMOUNT,
    eth: { feed: FEED },
    ...overrides,
  })

describe("quoteMove", () => {
  it("moving in, tips in DAI and buffers the shares below the current rate", async () => {
    const quoted = await quote(fakeChain(), "in", { proverTip: ONE })

    const relayerTip = releaseTip(ONE)
    const routed = AMOUNT - ONE - relayerTip
    const shares = (routed * ONE) / RATE
    expect(quoted).toMatchObject({
      relayerTip,
      routed,
      expectedOut: shares,
      minOut: (shares * 9_990n) / 10_000n,
      routeGas: ROUTE_GAS,
      gasUsed: RELEASE_GAS_WITHOUT_ROUTE + ROUTE_GAS,
    })
  })

  it("moving out, tips in shares at the vault's rate and takes the current rate", async () => {
    const quoted = await quote(fakeChain(), "out")

    const relayerTip = releaseTip(RATE)
    const routed = AMOUNT - relayerTip
    expect(relayerTip).toBeLessThan(releaseTip(ONE))
    expect(quoted).toMatchObject({
      relayerTip,
      routed,
      expectedOut: (routed * RATE) / ONE,
      minOut: (routed * RATE) / ONE,
    })
  })

  it.each(["in", "out"] as const)(
    "with the tips on top, routes %s the whole amount while gas prices move between quotes",
    async (direction) => {
      const chain = fakeChain({ baseFeeStep: parseGwei("1") })
      const onTop = await quote(chain, direction, { proverTip: ONE, tipsOnTop: true })
      expect(onTop.routed).toBe(AMOUNT)
      expect(onTop.amount).toBe(AMOUNT + ONE + onTop.relayerTip)
      // Quoting that gross again prices a newer tip, so the route comes up short.
      const again = await quote(chain, direction, { proverTip: ONE, amount: onTop.amount })
      expect(again.routed).toBeLessThan(AMOUNT)
    },
  )

  it("takes a buffer the caller gives", async () => {
    const quoted = await quote(fakeChain(), "out", { bufferBps: 50n })
    expect(quoted.minOut).toBe((quoted.expectedOut * 9_950n) / 10_000n)
    expect(() => bufferedMinOut(ONE, 10_000n)).toThrow(RangeError)
  })

  it.each(["in", "out"] as const)(
    "moves %s through a route that runs, whatever the vault's max reads say (Vaults V2 answer 0)",
    async (direction) => {
      const quoted = await quote(fakeChain({ maxDeposit: 0n, maxRedeem: 0n }), direction)
      expect(quoted.routed).toBeGreaterThan(0n)
    },
  )

  it("refuses an amount the tips use up", async () => {
    await expect(quote(fakeChain(), "in", { amount: releaseTip(ONE) })).rejects.toThrow(
      /must be below amount - proverTip/,
    )
    await expect(quote(fakeChain(), "in", { proverTip: AMOUNT })).rejects.toMatchObject({
      code: "move.tipsExceedAmount",
      data: { tips: AMOUNT.toString() },
    })
  })

  it("refuses a route that reverts", async () => {
    await expect(quote(fakeChain({ reverts: true }), "in")).rejects.toMatchObject({
      code: "move.routeReverts",
    })
  })

  it("refuses a route whose recovery data a sponsored withdrawal cannot carry", async () => {
    await expect(
      quoteMove(fakeChain(), routeOf(USDC_VAULT, TOO_LONG, fakeChain()), {
        direction: "in",
        amount: AMOUNT,
        eth: { feed: FEED },
      }),
    ).rejects.toMatchObject({ code: "move.routeTooLong" })
  })

  it("names the vault's limit when the route reverts on it", async () => {
    await expect(quote(fakeChain({ reverts: true, maxRedeem: 0n }), "out")).rejects.toMatchObject({
      code: "move.termsCapacity",
    })
  })
})

describe("quoteMove of a six-decimal asset", () => {
  /** USDC per whole share. */
  const USDC_RATE = 1_050_000n
  const chain = () => fakeChain({ asset: USDC, rate: USDC_RATE })
  const quoteUsdc = (direction: "in" | "out") => {
    const client = chain()
    const route = routeOf(USDC_VAULT, PSM, client)
    return quoteMove(client, route, { direction, amount: AMOUNT, eth: { feed: FEED } })
  }

  it("moving in, converts DAI to USDC units before it prices the shares", async () => {
    const quoted = await quoteUsdc("in")

    const routed = AMOUNT - releaseTip(ONE)
    const usdc = routed / USDC_SCALE
    const shares = (usdc * ONE) / USDC_RATE
    expect(quoted).toMatchObject({
      routed,
      conversionOut: usdc,
      conversionMinOut: usdc,
      expectedOut: shares,
      minOut: (shares * 9_990n) / 10_000n,
    })
  })

  it("moving out, prices the share tip and the swap back from the asset's six decimals", async () => {
    const quoted = await quoteUsdc("out")

    const relayerTip = releaseTip(RATE)
    const usdc = ((AMOUNT - relayerTip) * USDC_RATE) / ONE
    const dai = (usdc * USDC_SCALE * 9_999n) / 10_000n
    expect(quoted).toMatchObject({
      relayerTip,
      expectedOut: usdc,
      minOut: usdc,
      conversionOut: dai,
      conversionMinOut: (dai * (10_000n - EXIT_BUFFER_BPS)) / 10_000n,
    })
  })
})
