/**
 * Prices a swap as `quoteMove` prices a move: one relayer tip, in the source's token or through a
 * tip lane in the base's, and a floor for each step that returns a token, read down the route from
 * what the tip leaves. The simulated route, held to those floors, is what says the swap runs.
 */
import { WalletError } from "@obsidion/core/errors"
import type { UniswapV3Path } from "@oxide/l1-contracts/multi_step/index.js"
import { checkedMultiStepRemainder } from "@oxide/oxide-client/executors/multi_step_withdrawal.js"
import type { PortalTokenPrice } from "@oxide/oxide-client/partial_epoch_proof_profit.js"
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  ExecutionRevertedError,
  RawContractError,
  erc20Abi,
} from "viem"
import type { RelayerTipEstimate } from "../tip/l1OperationQuote.js"
import { PAR_TIP_TOKEN } from "../tip/tipQuote.js"
import type { EthUsdSource } from "../tip/tipQuote.js"
import { quoteStep } from "./conversion.js"
import type { HoldingRoute } from "./holdingDeployment.js"
import {
  MOVE_BUFFER_BPS,
  SIMULATION_COMMITMENT,
  bufferedMinOut,
  priceFloor,
  routeTip,
  simulateExecutorRoute,
  simulationRun,
  tipsExceedAmount,
  vaultShareTipPrice,
} from "./moveQuote.js"
import type { QuoteClient } from "./moveQuote.js"
import { MOVE_FEE_POOL_CUT } from "./moveRoute.js"
import { readAssetUsd } from "./price.js"
import { needsTipLane, sizeTipLane } from "./tipLane.js"
import type { TipLane } from "./tipLane.js"
import {
  SIZING_FLOORS,
  assertVaultSwapFits,
  compileVaultSwap,
  isDirectVaultSwap,
  joinSwap,
  vaultSwapPaths,
} from "./vaultSwapRoute.js"
import type { VaultSwapFloors } from "./vaultSwapRoute.js"

export interface VaultSwapQuote extends VaultSwapFloors, RelayerTipEstimate {
  /** The burn, in the source's token. */
  amount: bigint
  /** What the route keeps: the amount less the tip. */
  routed: bigint
  /** What the destination vault takes in at the current rates, in its asset. */
  assetOut: bigint
  /** What the destination vault mints at the current rates. */
  expectedOut: bigint
  /** Gas the simulated route used, within `gasUsed`. */
  routeGas: bigint
  /** The joined path the floors are for, which the build takes; absent when none joins them. */
  path?: UniswapV3Path
  /** Pays the relayer of a swap out of a spot holding, whose `relayerTip` is then zero. */
  tipLane?: TipLane
}

type SwapFloors = VaultSwapFloors & { path?: UniswapV3Path; tipLane?: TipLane | undefined }

/** USD per whole unit of a holding's asset: a spot asset at its price, any other at one. */
async function assetUsd(
  client: QuoteClient,
  { deployment }: HoldingRoute,
): Promise<PortalTokenPrice> {
  const { spot, held } = deployment
  const decimals = await client.readContract({
    address: held.asset,
    abi: erc20Abi,
    functionName: "decimals",
  })
  return spot ? readAssetUsd(client, spot.price, decimals) : { usdPerToken: 10n ** 18n, decimals }
}

type JoinedPaths = readonly [UniswapV3Path, ...UniswapV3Path[]]

const hasJoinedPaths = (paths: readonly UniswapV3Path[]): paths is JoinedPaths => paths.length > 0

/** Whether `error` is a call the chain ran and reverted, rather than a failure to read the chain. */
function isRevert(error: unknown): boolean {
  const cause = error instanceof WalletError ? error.cause : error
  return (
    cause instanceof BaseError &&
    cause.walk(
      (e) =>
        e instanceof ContractFunctionRevertedError ||
        e instanceof ContractFunctionZeroDataError ||
        e instanceof ExecutionRevertedError ||
        e instanceof RawContractError,
    ) !== null
  )
}

/**
 * `read` on each of `paths`, skipping those that revert. Throws any other failure, and the first
 * revert when every path reverts.
 */
async function eachPath<T>(
  paths: JoinedPaths,
  read: (path: UniswapV3Path) => Promise<T>,
): Promise<{ path: UniswapV3Path; value: T }[]> {
  const settled = await Promise.allSettled(paths.map(read))
  const kept: { path: UniswapV3Path; value: T }[] = []
  const reverts: unknown[] = []
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") kept.push({ path: paths[i]!, value: result.value })
    else if (isRevert(result.reason)) reverts.push(result.reason)
    else throw result.reason
  })
  if (kept.length === 0) throw reverts[0]
  return kept
}

/**
 * The best of `paths` that quote for `amount` of `from`'s asset, floored at the two assets' cross
 * price less the larger slippage of their spot sides. Throws `move.poolOffPrice` when the best pays under it.
 */
async function readJoinedSwap(
  client: QuoteClient,
  from: HoldingRoute,
  to: HoldingRoute,
  paths: JoinedPaths,
  amount: bigint,
): Promise<{ path: UniswapV3Path; out: bigint; minOut: bigint }> {
  const uniswapV3 = joinSwap(from, to)
  const [quotes, priceIn, priceOut] = await Promise.all([
    eachPath(paths, (path) => quoteStep(client, uniswapV3.exactIn({ path, minOut: 0n }), amount)),
    assetUsd(client, from),
    assetUsd(client, to),
  ])
  const { path, value: out } = quotes.reduce((most, quote) =>
    quote.value > most.value ? quote : most,
  )
  const atPrice =
    (amount * priceIn.usdPerToken * 10n ** BigInt(priceOut.decimals)) /
    (10n ** BigInt(priceIn.decimals) * priceOut.usdPerToken)
  const slippage = [from, to]
    .map(({ deployment }) => deployment.spot?.maxSlippageBps ?? 0n)
    .reduce((most, bps) => (bps > most ? bps : most))
  return { path, out, minOut: priceFloor(out, atPrice, slippage) }
}

/** The floors for `routed` of the source's token, and what the destination takes and mints now. */
async function readVaultSwapTerms(
  client: QuoteClient,
  from: HoldingRoute,
  to: HoldingRoute,
  routed: bigint,
): Promise<SwapFloors & { assetOut: bigint; expectedOut: bigint }> {
  const redeemOut = await from.terms.reader.previewRedeem(routed)
  const redeemMinOut = bufferedMinOut(redeemOut, MOVE_BUFFER_BPS.out)
  const deposit = async (assetOut: bigint, assetMinOut: bigint) => {
    const [expectedOut, least] = await Promise.all([
      to.terms.reader.previewDeposit(assetOut),
      to.terms.reader.previewDeposit(assetMinOut),
    ])
    return { assetOut, assetMinOut, expectedOut, minOut: bufferedMinOut(least, MOVE_BUFFER_BPS.in) }
  }
  if (isDirectVaultSwap(from, to)) {
    return { redeemMinOut, baseMinOut: 0n, ...(await deposit(redeemOut, redeemMinOut)) }
  }
  const paths = vaultSwapPaths(from, to)
  if (hasJoinedPaths(paths)) {
    const { path, out, minOut } = await readJoinedSwap(client, from, to, paths, redeemMinOut)
    return { redeemMinOut, baseMinOut: 0n, path, ...(await deposit(out, minOut)) }
  }
  const base = await from.conversion.quote("out", redeemMinOut)
  const [asset, floor] = await Promise.all([
    to.conversion.quote("in", base.out),
    to.conversion.quote("in", base.minOut),
  ])
  return { redeemMinOut, baseMinOut: base.minOut, ...(await deposit(asset.out, floor.minOut)) }
}

/**
 * Quotes a swap of `amount` of `from`'s shares into `to`. Throws `move.routeMismatch` for two
 * vaults no route joins, `move.routeTooLong` when the route cannot fit `recoveryMemo`,
 * `move.tipsExceedAmount` when the tip leaves nothing, `move.noTipRoute` when a swap out of a spot
 * holding has no tip lane, `move.poolOffPrice` when a joined path already pays under its floor or
 * the pool cannot pay the lane, and `move.routeUnread` when a read fails or the simulated route
 * reverts.
 */
export async function quoteVaultSwap(
  client: QuoteClient,
  from: HoldingRoute,
  to: HoldingRoute,
  args: {
    amount: bigint
    eth: EthUsdSource
    /** The memo the burn will carry, which sizes its recovery data. */
    recoveryMemo: Buffer
  },
): Promise<VaultSwapQuote> {
  const { amount } = args
  if (amount <= 0n) throw tipsExceedAmount(amount, 0n)
  assertVaultSwapFits(from, to, args.recoveryMemo)
  const source = { portal: from.deployment.held.portal, token: from.deployment.held.token }
  const simulate = (floors: SwapFloors, run: { executed: bigint; relayerTip: bigint }) => {
    const { tipLane, ...rest } = floors
    const routeArgs = { ...rest, recipientCommitment: SIMULATION_COMMITMENT }
    return simulateExecutorRoute(
      client,
      from.deployment,
      source,
      compileVaultSwap(from, to, { ...routeArgs, ...(tipLane && { tipLane }) }).route,
      run,
    )
  }
  const laned = needsTipLane(from, "out")
  // The route's gas does not depend on its amount: half of it is an amount the route gets. A swap
  // with joined paths is priced at the most any of those that run takes.
  const sizingGas = async () => {
    const paths = vaultSwapPaths(from, to)
    const { tipLane, ...run } = simulationRun(amount / 2n, laned)
    const size = (path?: UniswapV3Path) => simulate({ ...SIZING_FLOORS, path, tipLane }, run)
    if (!hasJoinedPaths(paths)) return size()
    const gas = await eachPath(paths, size)
    return gas.reduce((most, { value }) => (value > most ? value : most), 0n)
  }
  try {
    const token = laned ? PAR_TIP_TOKEN : await vaultShareTipPrice(client, from)
    const tip = await routeTip(client, args.eth, token, sizingGas)
    const tipLane = laned ? await sizeTipLane(client, from, tip.relayerTip) : undefined
    const relayerTip = tipLane ? 0n : tip.relayerTip
    const costs = relayerTip + (tipLane?.amount ?? 0n)
    if (amount <= costs) throw tipsExceedAmount(amount, costs)
    const routed = checkedMultiStepRemainder({
      amount,
      proverTip: 0n,
      relayerTip,
      feePoolCut: MOVE_FEE_POOL_CUT.amount,
      fixed: tipLane ? [tipLane.amount] : [],
    })
    const { assetOut, expectedOut, ...floors } = await readVaultSwapTerms(client, from, to, routed)
    // The route as the release runs it, held to its floors.
    await simulate({ ...floors, tipLane }, { executed: amount, relayerTip })
    return {
      ...floors,
      amount,
      routed,
      assetOut,
      expectedOut,
      ...tip,
      relayerTip,
      ...(tipLane && { tipLane }),
    }
  } catch (error) {
    if (error instanceof WalletError) throw error
    throw new WalletError("move.routeUnread", String(error), { cause: error })
  }
}
