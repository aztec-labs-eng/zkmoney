// A token position sent to an L1 address: one withdrawal of its bridge whose route swaps it to
// another token position's token, unwraps the wrapped native token to ETH, or pays it as it is.
import type { MultiStepFeature, PositionFeature } from "@obsidion/core/oxide"
import { adapters, withdrawalRoute } from "@oxide/l1-contracts/multi_step/index.js"
import type { LaneBuilder, Step } from "@oxide/l1-contracts/multi_step/index.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { WalletError } from "@obsidion/core/errors"
import { WethAdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import { erc20Abi, getAddress, isAddressEqual, type Address, type PublicClient } from "viem"
import {
  readTipPrices,
  readTokenPrice,
  tipQuote,
  withTipMargin,
  type EthUsdSource,
} from "../tip/tipQuote.js"
import { readLitePsm } from "./conversions/psm.js"
import {
  feedBound,
  quoteExactInput,
  reversed,
  swapHops,
  type Hop,
  type Path,
} from "./conversions/uniswapV3.js"
import { requireAdapter } from "./vaultConversion.js"
import type { VaultRouteDeployment } from "./vaultDeployment.js"
import {
  RELEASE_GAS_WITHOUT_ROUTE,
  shareTipPrice,
  simulateExecutorRoute,
  VaultTipExceedsAmountError,
} from "./vaultMoveQuote.js"
import {
  buildRouteWithdrawal,
  type VaultMove,
  type VaultMoveArgs,
  type VaultMoveRoute,
} from "./vaultRoute.js"

type Client = Pick<
  PublicClient,
  "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract"
>

/** What a send pays: a token position's token, or ETH when `native` and it is wrapped ETH. */
export interface SendTarget {
  position: PositionFeature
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

/** Throws `position.notNative` unless `token` is the wrapped native token. */
export async function assertWrapsNative(
  client: Pick<PublicClient, "readContract">,
  feature: MultiStepFeature,
  token: Address,
): Promise<void> {
  if (!(await wrapsNative(client, feature, token))) {
    throw new WalletError("position.notNative", token)
  }
}

const tokenOf = (position: PositionFeature) => getAddress(position.position.underlying)

/** A direct pool `from`'s or `to`'s `pairs` names, else both rows' paths through USDC. */
export async function sendPath(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  from: PositionFeature,
  to: PositionFeature,
): Promise<Path> {
  const [tokenIn, tokenOut] = [tokenOf(from), tokenOf(to)]
  const direct = pairFee(to, tokenIn) ?? pairFee(from, tokenOut)
  if (direct !== undefined) return { tokenIn, hops: [{ fee: direct, tokenOut }] }
  if (from.path === undefined || to.path === undefined) {
    throw new Error(`no pool joins ${from.id} and ${to.id}: name one in pairs, or a path on both`)
  }
  const { gem: usdc } = await readLitePsm(client)
  const out = reversed({ tokenIn: usdc, hops: swapHops(from.path, tokenIn) })
  const hops = [...out.hops, ...swapHops(to.path, tokenOut)] as [...Hop[], Hop]
  return { tokenIn, hops }
}

function pairFee(position: PositionFeature, token: Address): number | undefined {
  const pair = position.pairs
    ?.split(",")
    .map((p) => p.split(":"))
    .find(([address]) => isAddressEqual(address as Address, token))
  return pair && Number(pair[1])
}

/** The route that swaps, then unwraps, as `terms` need, and pays `terms.recipient`. */
export function sendRoute(
  deployment: VaultRouteDeployment,
  feature: MultiStepFeature,
  terms: SendTerms,
): VaultMoveRoute {
  if (deployment.kind !== "token") throw new Error("only a token position sends")
  const { chainId } = deployment
  const steps: Step[] = []
  if (terms.path) {
    const configs = { uniswapV3: { address: requireAdapter(feature, "uniswapV3") } }
    steps.push(adapters({ chainId, configs }).uniswapV3.exactIn({ ...terms, path: terms.path }))
  }
  if (terms.target.native) {
    const weth = tokenOf(terms.target.position)
    const configs = { weth: { address: requireAdapter(feature, "weth"), weth } }
    steps.push(adapters({ chainId, configs }).weth.unwrap())
  }
  const route = withdrawalRoute({ token: deployment.vault.address }).remainder((lane) =>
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
 * feed bound. A pool under the floor throws `FeedBoundError` before any burn.
 */
export async function quoteSend(
  client: Client,
  deployment: VaultRouteDeployment,
  feature: MultiStepFeature,
  args: {
    source: PositionFeature
    target: SendTarget
    amount: bigint
    recipient: Address
    eth: EthUsdSource
  },
): Promise<SendQuote> {
  const { source, target, amount, recipient } = args
  if (target.native) await assertWrapsNative(client, feature, tokenOf(target.position))
  const path = isAddressEqual(tokenOf(source), tokenOf(target.position))
    ? undefined
    : await sendPath(client, source, target.position)
  const sizing = sendRoute(deployment, feature, {
    target,
    recipient,
    minOut: 1n,
    ...(path ? { path } : {}),
  })
  const portal = { portal: deployment.position.portal, token: deployment.vault.address }
  const [block, feeValues, prices, routeGas] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: args.eth, token: await shareTipPrice(client, deployment) }),
    simulateExecutorRoute(client, deployment, portal, sizing.route, amount),
  ])
  const gasToCover = RELEASE_GAS_WITHOUT_ROUTE + routeGas + 2n * UINT256_EXTRA_CALLDATA_GAS
  const relayerTip = withTipMargin(tipQuote(prices, { gasToCover, block, feeValues }))
  const routed = amount - relayerTip
  if (routed <= 0n) throw new VaultTipExceedsAmountError(amount, relayerTip)
  if (!path) return { relayerTip, routed, out: routed, minOut: 0n }
  const [out, atFeed] = await Promise.all([
    quoteExactInput(client, path, routed),
    valueIn(client, source, target.position, routed),
  ])
  return { relayerTip, routed, path, out, minOut: feedBound(out, atFeed) }
}

/** `amount` of `from`'s token in `to`'s token, at the two rows' feeds. */
async function valueIn(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  from: PositionFeature,
  to: PositionFeature,
  amount: bigint,
): Promise<bigint> {
  const priced = async (position: PositionFeature) => {
    if (!position.priceFeed) throw new Error(`${position.id} names no priceFeed`)
    const decimals = await client.readContract({
      address: tokenOf(position),
      abi: erc20Abi,
      functionName: "decimals",
    })
    const { usdPerToken } = await readTokenPrice(client, {
      kind: "feed",
      feed: getAddress(position.priceFeed),
      decimals,
    })
    return { unit: 10n ** BigInt(decimals), usdPerToken }
  }
  const [a, b] = await Promise.all([priced(from), priced(to)])
  return (amount * a.usdPerToken * b.unit) / (a.unit * b.usdPerToken)
}

export type SendArgs = Omit<
  VaultMoveArgs,
  "direction" | "minOut" | "conversionMinOut" | "recipientCommitment"
>

export const buildSend = (
  deployment: VaultRouteDeployment,
  feature: MultiStepFeature,
  terms: SendTerms,
  args: SendArgs,
): VaultMove => buildRouteWithdrawal(deployment, sendRoute(deployment, feature, terms), args)
