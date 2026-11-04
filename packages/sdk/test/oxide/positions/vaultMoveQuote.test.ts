import { describe, expect, it } from "vitest"
import { L1_OPERATION_TIP_MARGIN_BPS } from "@obsidion/core/constants"
import { ETH_USD_FEED_DECIMALS, weiToUSD } from "@oxide/oxide-client/eth_usd_price_feed.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  WEI_PER_ETH,
  estimateL1OperationFeeValues,
  gasCostAtQuotePrice,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { parseGwei, type Address, type PublicClient, type StateOverride } from "viem"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import {
  RELEASE_GAS_WITHOUT_ROUTE,
  VaultCapacityError,
  VaultRouteSimulationError,
  VaultTipExceedsAmountError,
  bufferedMinOut,
  quoteVaultMove,
} from "../../../src/oxide/positions/vaultMoveQuote.js"
import { DAI_USDS, USDS, USDS_VAULT } from "./vaultFixtures.js"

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

/** A USDS vault at `RATE`, an ETH/USD feed, and a route that runs in `SIMULATED_GAS`. */
function fakeChain({ maxDeposit = 10n ** 30n, maxRedeem = 10n ** 30n, reverts = false } = {}) {
  const readContract = async ({
    functionName,
    args = [],
    stateOverride,
  }: {
    functionName: string
    args?: readonly unknown[]
    stateOverride?: StateOverride
  }) => {
    const [arg] = args as [bigint & Address]
    switch (functionName) {
      case "latestRoundData":
        return [0n, ETH_USD, 0n, NOW, 0n]
      case "decimals":
        return 18
      case "asset":
        return USDS
      case "balanceOf": {
        const wanted = mappingSlot(arg, BALANCE_SLOT)
        const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
        return hit ? BigInt(hit.value) : 0n
      }
      case "maxDeposit":
      case "maxRedeem":
        return functionName === "maxDeposit" ? maxDeposit : maxRedeem
      case "convertToShares":
        return (arg * ONE) / RATE
      case "convertToAssets":
        return (arg * RATE) / ONE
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
    getBlock: async () => ({ number: 7n, baseFeePerGas: BASE_FEE, timestamp: NOW }),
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
  overrides: { amount?: bigint; proverTip?: bigint; bufferBps?: bigint } = {},
) =>
  quoteVaultMove(client, USDS_VAULT, DAI_USDS, {
    direction,
    amount: AMOUNT,
    eth: { feed: FEED },
    ...overrides,
  })

describe("quoteVaultMove", () => {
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

  it("takes a buffer the caller gives", async () => {
    const quoted = await quote(fakeChain(), "out", { bufferBps: 50n })
    expect(quoted.minOut).toBe((quoted.expectedOut * 9_950n) / 10_000n)
    expect(() => bufferedMinOut(ONE, 10_000n)).toThrow(RangeError)
  })

  it.each([
    { direction: "in" as const, chain: { maxDeposit: ONE } },
    { direction: "out" as const, chain: { maxRedeem: ONE } },
  ])("refuses to move $direction more than the vault takes now", async ({ direction, chain }) => {
    await expect(quote(fakeChain(chain), direction)).rejects.toThrow(VaultCapacityError)
  })

  it("refuses an amount the tips use up", async () => {
    await expect(quote(fakeChain(), "in", { amount: releaseTip(ONE) })).rejects.toThrow(
      /must be below amount - proverTip/,
    )
    await expect(quote(fakeChain(), "in", { proverTip: AMOUNT })).rejects.toThrow(
      VaultTipExceedsAmountError,
    )
  })

  it("refuses a route that reverts", async () => {
    await expect(quote(fakeChain({ reverts: true }), "in")).rejects.toThrow(
      VaultRouteSimulationError,
    )
  })

  it("names the vault's limit when the route reverts on it", async () => {
    await expect(quote(fakeChain({ reverts: true, maxRedeem: 0n }), "out")).rejects.toThrow(
      VaultCapacityError,
    )
  })
})
