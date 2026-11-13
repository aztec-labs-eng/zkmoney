import type { ExecutorHolding, SpotHolding, SwapHop } from "@obsidion/core/oxide"
import { UniswapV3AdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  HttpRequestError,
  RawContractError,
  decodeFunctionData,
  getAddress,
  hexToNumber,
  parseGwei,
  size,
  sliceHex,
} from "viem"
import type { Address, Hex, PublicClient, StateOverride } from "viem"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { PSM_MAINNET } from "../../../src/oxide/holdings/conversions/psm.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  DAI,
  USDC,
  USDS,
  VAULT,
  WETH,
  WETH_ADAPTER,
  spotHolding,
  vaultHolding,
} from "./holdingFixtures.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
export const WBTC = address(0xb7c)
export const ETH_FEED = address(0xfe1)
export const BTC_FEED = address(0xfe2)
export const USDS_VAULT = address(0x7a05)
const PSM = getAddress(PSM_MAINNET.litePsm)
export const NOW = 1_800_000_000n
const BALANCE_SLOT = 0n
export const ONE = 10n ** 18n

const DECIMALS: Record<Address, number> = { [DAI]: 18, [USDC]: 6, [WETH]: 18, [WBTC]: 8 }
/** USD per whole token, 18 decimals. */
const USD: Record<Address, bigint> = {
  [DAI]: ONE,
  [USDC]: ONE,
  [WETH]: 3_000n * ONE,
  [WBTC]: 60_000n * ONE,
}

export const spot = (token: Address, path: SwapHop[], over: Partial<SpotHolding["spot"]> = {}) => {
  const held = spotHolding("UniswapV3", token, {
    price: { kind: "chainlink", feed: token === WBTC ? BTC_FEED : ETH_FEED },
    path,
    maxSlippageBps: 200,
    ...over,
  })
  return {
    ...held,
    held: { ...held.held, portal: address(0x9000 + Number(BigInt(token) % 4096n)) },
  }
}
export const wethSpot = (over?: Partial<SpotHolding["spot"]>) =>
  spot(WETH, [{ fee: 500, token: WETH }], over)
export const wbtcSpot = (over?: Partial<SpotHolding["spot"]>) =>
  spot(
    WBTC,
    [
      { fee: 500, token: WETH },
      { fee: 500, token: WBTC },
    ],
    over,
  )
/** A vault of USDC, as steakUSDC is. */
export const usdcVault = (): ExecutorHolding => vaultHolding("Psm")
/** A vault of USDS, reached through Sky's converter. */
export const usdsVault = (): ExecutorHolding => {
  const held = vaultHolding("DaiUsds")
  return {
    ...held,
    held: { ...held.held, underlying: USDS_VAULT, token: USDS_VAULT, portal: address(0x9077) },
  }
}

/** The tokens a packed Uniswap V3 path runs through, and its fees. */
export function unpack(path: Hex) {
  const tokens = [sliceHex(path, 0, 20)]
  const fees: number[] = []
  for (let at = 20; at < size(path); at += 23) {
    fees.push(hexToNumber(sliceHex(path, at, at + 3)))
    tokens.push(sliceHex(path, at + 3, at + 23))
  }
  return { tokens: tokens.map((token) => getAddress(token)), fees }
}

/**
 * Mainnet with a USDC vault at one share per USDC, the feeds at $3,000 and $60,000, and pools that
 * pay the feeds' cross price less each pool's fee, times `poolBps`. The executor's gas grows with
 * the route's calldata.
 */
export function fakeChain(
  poolBps = 10_000n,
  { revertsOn = [] as Hex[], unreachableOn = [] as Hex[] } = {},
) {
  const runs = (on: Hex[]) => (data: Hex) =>
    on.some((path) => data.toLowerCase().includes(path.slice(2).toLowerCase()))
  const [reverts, unreachable] = [runs(revertsOn), runs(unreachableOn)]
  // As viem reports a call the node ran and that reverted.
  const failure = { status: "failure", error: new RawContractError({ data: "0xdeadbeef" }) }
  const routes: Hex[] = []
  const readContract = async ({
    address: at,
    functionName,
    args = [],
    stateOverride,
  }: {
    address: Address
    functionName: string
    args?: readonly unknown[]
    stateOverride?: StateOverride
  }) => {
    at = getAddress(at)
    if (at === PSM) return { dai: DAI, gem: USDC, to18ConversionFactor: 10n ** 12n }[functionName]
    const [arg] = args as [bigint & Address]
    switch (functionName) {
      case "asset":
        return { [VAULT]: USDC, [USDS_VAULT]: USDS }[at]
      case "DAI":
        return DAI
      case "WETH":
        return at === WETH_ADAPTER ? WETH : undefined
      case "USDS":
        return USDS
      case "decimals":
        return at === ETH_FEED || at === BTC_FEED ? 8 : at === VAULT ? 6 : DECIMALS[at] ?? 18
      case "latestRoundData":
        return [1n, ((at === BTC_FEED ? USD[WBTC] : USD[WETH]) / ONE) * 10n ** 8n, 0n, NOW, 1n]
      case "balanceOf": {
        const hit = stateOverride?.[0]?.stateDiff?.find(
          (entry) => entry.slot === mappingSlot(arg, BALANCE_SLOT),
        )
        return hit ? BigInt(hit.value) : 0n
      }
      case "previewDeposit":
      case "previewRedeem":
      case "convertToAssets":
        return arg
      default:
        throw new Error(`unexpected ${functionName} on ${at}`)
    }
  }
  const swap = (path: Hex, amount: bigint) => {
    const { tokens, fees } = unpack(path)
    const [tokenIn, tokenOut] = [tokens[0]!, tokens.at(-1)!]
    const worth =
      (amount * USD[tokenIn]! * 10n ** BigInt(DECIMALS[tokenOut]!)) /
      (10n ** BigInt(DECIMALS[tokenIn]!) * USD[tokenOut]!)
    const kept = fees.reduce((out, fee) => (out * (1_000_000n - BigInt(fee))) / 1_000_000n, worth)
    return (kept * poolBps) / 10_000n
  }
  const simulateBlocks = async ({ blocks: [block] }: never) => {
    const { calls, stateOverrides } = block as {
      calls: { data?: Hex }[]
      stateOverrides: [{ stateDiff: [{ value: Hex }] }]
    }
    const amount = BigInt(stateOverrides[0].stateDiff[0].value)
    if (calls.some(({ data }) => data && unreachable(data))) {
      throw new HttpRequestError({ url: "https://rpc.invalid", status: 429 })
    }
    if (calls.length === 1) {
      if (reverts(calls[0]!.data!)) return [{ calls: [failure] }]
      routes.push(calls[0]!.data!)
      return [{ calls: [{ status: "success", gasUsed: 200_000n + BigInt(size(calls[0]!.data!)) }] }]
    }
    const { args } = decodeFunctionData({ abi: UniswapV3AdapterAbi, data: calls[1]!.data! })
    if (reverts(calls[1]!.data!)) return [{ calls: [{ status: "success", result: 0n }, failure] }]
    const out = swap(args[0] as Hex, amount)
    return [
      {
        calls: [
          { status: "success", result: 0n },
          { status: "success" },
          { status: "success", result: out },
        ],
      },
    ]
  }
  return {
    routes,
    swap,
    getChainId: async () => 1,
    readContract,
    simulateBlocks,
    getBlock: async () => ({ number: 7n, baseFeePerGas: parseGwei("10"), timestamp: NOW }),
    estimateMaxPriorityFeePerGas: async () => parseGwei("1"),
  } as unknown as PublicClient & { routes: Hex[]; swap: (path: Hex, amount: bigint) => bigint }
}

export const bind = (client: PublicClient, holding: ExecutorHolding) =>
  readHoldingRoute(client, HOLDING_ADAPTERS, holding)

export const pair = async (from: ExecutorHolding, to: ExecutorHolding, client = fakeChain()) => ({
  client,
  from: await bind(client, from),
  to: await bind(client, to),
})
