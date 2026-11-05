// A spot holding sent to an L1 address: one withdrawal of its bridge whose route swaps it to
// another spot holding's token, unwraps the wrapped native token to ETH, or pays it as it is.
import type { MultiStepFeature, SpotFeature } from "@obsidion/core/oxide"
import { adapters, withdrawalRoute } from "@oxide/l1-contracts/multi_step/index.js"
import type { LaneBuilder, Step } from "@oxide/l1-contracts/multi_step/index.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { WalletError } from "@obsidion/core/errors"
import { WethAdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import { erc20Abi, getAddress, isAddressEqual } from "viem"
import type { Address, PublicClient } from "viem"
import { readTipPrices, readTokenPrice, tipQuote, withTipMargin } from "../tip/tipQuote.js"
import type { EthUsdSource } from "../tip/tipQuote.js"
import { readLitePsm } from "./conversions/psm.js"
import { feedBound, quoteExactInput, reversed, swapHops } from "./conversions/uniswapV3.js"
import type { Hop, Path } from "./conversions/uniswapV3.js"
import { requireAdapter } from "./conversion.js"
import type { HoldingDeployment, HoldingRoute } from "./holdingDeployment.js"
import {
  RELEASE_GAS_WITHOUT_ROUTE,
  heldTipPrice,
  simulateExecutorRoute,
  tipsExceedAmount,
} from "./moveQuote.js"
import { buildRouteWithdrawal } from "./moveRoute.js"
import type { BuiltMove, MoveArgs, CompiledMove } from "./moveRoute.js"

type Client = Pick<
  PublicClient,
  "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract"
>

/** What a send pays: a spot holding's token, or ETH when `native` and it is wrapped ETH. */
export interface SendTarget {
  holding: SpotFeature
  native: boolean
}

/** A send's route: the swap, when the tokens differ, and its floor. */
export interface SendTerms {
  target: SendTarget
  recipient: Address
  path?: Path
  minOut: bigint
}

/** Whether the feature's WETH adapter wraps `token`: the chain's wrapped native token. */
export async function wrapsNative(
  client: Pick<PublicClient, "readContract">,
  feature: MultiStepFeature,
  token: Address,
): Promise<boolean> {
  if (!feature.adapters.weth) return false
  const wrapped = await client.readContract({
    address: feature.adapters.weth as Address,
    abi: WethAdapterAbi,
    functionName: "WETH",
  })
  return isAddressEqual(wrapped, token)
}

/** Throws `holding.notNative` unless `token` is the wrapped native token. */
export async function assertWrapsNative(
  client: Pick<PublicClient, "readContract">,
  feature: MultiStepFeature,
  token: Address,
): Promise<void> {
  if (!(await wrapsNative(client, feature, token))) {
    throw new WalletError("holding.notNative", token)
  }
}

const tokenOf = (holding: SpotFeature) => getAddress(holding.held.underlying)

/** A direct pool `from`'s or `to`'s `pair.direct` names, else both rows' paths through USDC. */
export async function sendPath(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  from: SpotFeature,
  to: SpotFeature,
): Promise<Path> {
  const [tokenIn, tokenOut] = [tokenOf(from), tokenOf(to)]
  const direct = pairFee(to, tokenIn) ?? pairFee(from, tokenOut)
  if (direct !== undefined) return { tokenIn, hops: [{ fee: direct, tokenOut }] }
  if (from.pair.path === undefined || to.pair.path === undefined) {
    throw new WalletError(
      "holding.noRoute",
      `no pool joins ${from.id} and ${to.id}: name one in pairs, or a path on both`,
    )
  }
  const { gem: usdc } = await readLitePsm(client)
  const out = reversed({ tokenIn: usdc, hops: swapHops(from.pair.path, tokenIn) })
  const hops = [...out.hops, ...swapHops(to.pair.path, tokenOut)] as [...Hop[], Hop]
  return { tokenIn, hops }
}

function pairFee(holding: SpotFeature, token: Address): number | undefined {
  const pair = holding.pair.direct
    ?.split(",")
    .map((p) => p.split(":"))
    .find(([address]) => isAddressEqual(address as Address, token))
  return pair && Number(pair[1])
}

/** The route that swaps, then unwraps, as `terms` need, and pays `terms.recipient`. */
export function sendRoute(
  deployment: HoldingDeployment,
  feature: MultiStepFeature,
  terms: SendTerms,
): CompiledMove {
  if (deployment.kind !== "spot")
    throw new WalletError("holding.noRoute", "only a spot holding sends")
  const { chainId } = deployment
  const steps: Step[] = []
  if (terms.path) {
    const configs = { uniswapV3: { address: requireAdapter(feature, "uniswapV3") } }
    steps.push(adapters({ chainId, configs }).uniswapV3.exactIn({ ...terms, path: terms.path }))
  }
  if (terms.target.native) {
    const weth = tokenOf(terms.target.holding)
    const configs = { weth: { address: requireAdapter(feature, "weth"), weth } }
    steps.push(adapters({ chainId, configs }).weth.unwrap())
  }
  const route = withdrawalRoute({ token: deployment.held.token }).remainder((lane) =>
    steps.reduce<LaneBuilder>((built, step) => built.step(step), lane).to(terms.recipient),
  )
  return { route, calls: steps.map((s) => ({ target: s.adapter, call: s.fn })) }
}

export interface SendQuote {
  relayerTip: bigint
  /** What the route takes: the amount less the tip. */
  routed: bigint
  path?: Path
  /** What the recipient gets at the pool's price now, and the route's floor. */
  out: bigint
  minOut: bigint
}

/**
 * The tip, in the source token at its feed, and the swap's floor: the two feeds' price less the
 * feed bound. A pool under the floor throws `move.feedBound` before any burn.
 */
export async function quoteSend(
  client: Client,
  holding: Pick<HoldingRoute, "deployment" | "terms">,
  feature: MultiStepFeature,
  args: {
    source: SpotFeature
    target: SendTarget
    amount: bigint
    recipient: Address
    eth: EthUsdSource
  },
): Promise<SendQuote> {
  const { source, target, amount, recipient } = args
  const { deployment } = holding
  if (target.native) await assertWrapsNative(client, feature, tokenOf(target.holding))
  const path = isAddressEqual(tokenOf(source), tokenOf(target.holding))
    ? undefined
    : await sendPath(client, source, target.holding)
  const sizing = sendRoute(deployment, feature, {
    target,
    recipient,
    minOut: 1n,
    ...(path ? { path } : {}),
  })
  const portal = { portal: deployment.held.portal, token: deployment.held.token }
  const [block, feeValues, prices, routeGas] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: args.eth, token: await heldTipPrice(client, holding) }),
    simulateExecutorRoute(client, deployment, portal, sizing.route, amount),
  ])
  const gasToCover = RELEASE_GAS_WITHOUT_ROUTE + routeGas + 2n * UINT256_EXTRA_CALLDATA_GAS
  const relayerTip = withTipMargin(tipQuote(prices, { gasToCover, block, feeValues }))
  const routed = amount - relayerTip
  if (routed <= 0n) throw tipsExceedAmount(amount, relayerTip)
  if (!path) return { relayerTip, routed, out: routed, minOut: 0n }
  const [out, atFeed] = await Promise.all([
    quoteExactInput(client, path, routed),
    valueIn(client, source, target.holding, routed),
  ])
  return { relayerTip, routed, path, out, minOut: feedBound(out, atFeed) }
}

/** `amount` of `from`'s token in `to`'s token, at the two rows' feeds. */
async function valueIn(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  from: SpotFeature,
  to: SpotFeature,
  amount: bigint,
): Promise<bigint> {
  const priced = async (holding: SpotFeature) => {
    if (!holding.feed)
      throw new WalletError("holding.unsupported", `${holding.id} names no priceFeed`)
    const decimals = await client.readContract({
      address: tokenOf(holding),
      abi: erc20Abi,
      functionName: "decimals",
    })
    const { usdPerToken } = await readTokenPrice(client, {
      kind: "feed",
      feed: getAddress(holding.feed),
      decimals,
    })
    return { unit: 10n ** BigInt(decimals), usdPerToken }
  }
  const [a, b] = await Promise.all([priced(from), priced(to)])
  return (amount * a.usdPerToken * b.unit) / (a.unit * b.usdPerToken)
}

export type SendArgs = Omit<
  MoveArgs,
  "direction" | "minOut" | "conversionMinOut" | "recipientCommitment"
>

export const buildSend = (
  deployment: HoldingDeployment,
  feature: MultiStepFeature,
  terms: SendTerms,
  args: SendArgs,
): BuiltMove => buildRouteWithdrawal(deployment, sendRoute(deployment, feature, terms), args)
