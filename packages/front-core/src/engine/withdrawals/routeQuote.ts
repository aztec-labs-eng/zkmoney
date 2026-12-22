/** A withdrawal route's fee and estimate: read off its executor, or simulated for a swap. */
import { l1PublicClient, type PageChainConfig } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"
import type { QueryState } from "../runtime/query"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  stablecoinPayoutDecimals,
  executorPayoutAdapters,
  quoteExecutorSwap,
  quoteSwappedExecutorPayout,
  quoteStablecoinPayout,
  type RelayerTipEstimate,
  type SwapEscrowOutput,
  type WithdrawalExecutor,
} from "@obsidion/sdk"
import type { Address } from "viem"
import {
  executorRail,
  requireEthPayoutRail,
  type ExecutorRail,
  type MultiStepExecutorReads,
} from "./executorRail"
import { withdrawalExecutor, type ExecutorReads } from "./withdrawalFee"

/** The DAI a route takes off the burn, priced live. */
export interface WithdrawalFee {
  /**
   * What the burn's executor keeps from the burn: the plain executor's fee, or the protocol fee a
   * route on the MultiStepExecutor pays the fee jar.
   */
  withdrawalFee: bigint
  /** Who receives `withdrawalFee`. Absent when it names nobody. */
  feeBeneficiary?: Address
  /**
   * What the plain withdrawal executor pays whoever finalizes the release on L1. Zero on the
   * MultiStepExecutor, whose release pays `swapRelayerTip`.
   */
  withdrawalRelayerTip: bigint
  /** DAI the MultiStepExecutor release pays whoever runs its swap. Zero on the stablecoin executor. */
  swapRelayerTip: bigint
  /** What the portal pays the first prover of the burn's checkpoint. */
  proverTip: bigint
  /** Every component summed: the whole fee, and the atomic floor an amount has to clear. */
  floorAtomic: bigint
}

export interface SwapEstimate {
  /** Exact output in the selected asset's smallest unit. */
  amountOut: bigint
  /** Decimal exponent for formatting `amountOut`. */
  decimals: number
  /** ETH the gas share pays, wei. Absent without one. */
  gasOut?: bigint
}

/**
 * `status` tracks the estimate; the fee is priced on its own. The direct route answers both outright.
 * A swap route's `fee` is undefined until its first simulation, so every figure and gate reads `fee`,
 * never `status` alone.
 */
export interface WithdrawalQuoteState {
  status: "loading" | "ready" | "unavailable"
  /** The route's fee. Kept while the same route reloads, so the floor never flickers away. */
  fee?: WithdrawalFee
  /** The output for the exact amount. Absent while only the fee is priced, and for an amount below the floor. */
  estimate?: SwapEstimate
}

/** One simulation's answer: the fee always, the output only for a real amount above the floor. */
export interface SwapQuote {
  fee: WithdrawalFee
  estimate?: SwapEstimate
}

export type SwapArgs = {
  output: SwapEscrowOutput
  /** Absent prices the route alone, on a reference amount. */
  amountAtomic?: bigint
  /** Absent prices against a placeholder recipient. */
  recipient?: Address
  proverTip?: bigint
  /** DAI the executor swaps to ETH for the recipient. */
  daiForGas?: bigint
}
/** The page's reads a route's quote takes: its L1 client's config, and its executor reads. */
export interface RouteQuoteReads {
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl" | "l1ChainId">
  chain: ExecutorReads & MultiStepExecutorReads
}

/** Priced when there is no amount yet. Gas does not depend on the swap size, so any fillable amount serves. */
const REFERENCE_AMOUNT = 1_000n * 10n ** 18n
/** Priced when there is no recipient yet: an address that accepts ETH and holds no code. */
const REFERENCE_RECIPIENT = "0x000000000000000000000000000000000000dEaD" as Address

/** The direct route's output: the burn amount itself, so it needs no simulation to answer. */
const echoEstimate = (amountAtomic?: bigint): SwapEstimate | undefined =>
  amountAtomic !== undefined && amountAtomic > 0n
    ? { amountOut: amountAtomic, decimals: DEFAULT_DECIMALS }
    : undefined

/** The executor terms a quote prices: its fee, and who receives it. */
export type ExecutorTerms = Pick<WithdrawalExecutor, "fee" | "beneficiary">

/** A stablecoin executor route's whole fee at `proverTip`: the executor's fee and the tips. */
export function routeFee(
  proverTip: bigint,
  { fee: withdrawalFee, beneficiary }: ExecutorTerms,
): WithdrawalFee {
  return {
    withdrawalFee,
    ...(beneficiary ? { feeBeneficiary: beneficiary } : {}),
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    swapRelayerTip: 0n,
    proverTip,
    floorAtomic: withdrawalFee + WITHDRAW_RELAYER_TIP + proverTip,
  }
}

/**
 * Price the route that pays this withdrawal on `tuple`'s deployment: a stablecoin payout's, on the
 * `MultiStepExecutor` where it has the route's adapters and else on the stablecoin withdrawal
 * executor, or ETH, which refuses a deployment whose executor lacks the swap's adapters. The fee is
 * always answered: an amount the fee leaves nothing of gets its floor back without an estimate, and
 * no amount at all prices the route on a reference amount.
 */
export async function simulateSwapForTuple(
  args: SwapArgs,
  tuple: OxideEnvTuple,
  page: RouteQuoteReads,
): Promise<SwapQuote> {
  const { output } = args
  if (output !== "ETH") {
    const adapters = executorPayoutAdapters(output, (args.daiForGas ?? 0n) > 0n)
    const rail = await executorRail(page.chain, tuple, adapters)
    return rail
      ? quotePayoutOnExecutor({ ...args, output }, rail, page)
      : quoteStablecoinRoute({ ...args, output }, tuple, page)
  }
  return quoteEthOnExecutor(args, await requireEthPayoutRail(page.chain, tuple), page)
}

/**
 * A route's whole fee on the `MultiStepExecutor`: the protocol fee, the prover's tip and the
 * release's tip, which the route's simulation prices. No plain relayer tip applies.
 */
function executorRouteFee(
  { deployment, fee: withdrawalFee }: ExecutorRail,
  proverTip: bigint,
  { relayerTip }: RelayerTipEstimate,
): WithdrawalFee {
  return {
    withdrawalFee,
    feeBeneficiary: deployment.feeJar,
    withdrawalRelayerTip: 0n,
    swapRelayerTip: relayerTip,
    proverTip,
    floorAtomic: withdrawalFee + proverTip + relayerTip,
  }
}

/** A USDC, USDT or gas-share payout on the deployment's `MultiStepExecutor`. */
async function quotePayoutOnExecutor(
  args: SwapArgs & { output: "DAI" | "USDC" | "USDT" },
  rail: ExecutorRail,
  page: RouteQuoteReads,
): Promise<SwapQuote> {
  const { output, amountAtomic, proverTip = 0n, daiForGas = 0n } = args
  const exact =
    amountAtomic !== undefined && amountAtomic > rail.fee + proverTip + daiForGas + 1n
      ? amountAtomic
      : undefined
  const { tip, amountOut, gasOut } = await quoteSwappedExecutorPayout(
    l1PublicClient(page.config),
    { chainId: BigInt(page.config.l1ChainId) },
    rail,
    {
      amount: exact ?? REFERENCE_AMOUNT + daiForGas,
      proverTip,
      output,
      daiForGas,
      recipient: args.recipient ?? REFERENCE_RECIPIENT,
    },
  )
  return {
    fee: executorRouteFee(rail, proverTip, tip),
    estimate:
      exact === undefined || amountOut === undefined
        ? undefined
        : {
            amountOut,
            decimals: stablecoinPayoutDecimals(output),
            ...(gasOut === undefined ? {} : { gasOut }),
          },
  }
}

/** An ETH payout on the deployment's `MultiStepExecutor`. */
async function quoteEthOnExecutor(
  args: SwapArgs,
  rail: ExecutorRail,
  page: RouteQuoteReads,
): Promise<SwapQuote> {
  const { deployment, fee: withdrawalFee } = rail
  const proverTip = args.proverTip ?? 0n
  const exact =
    args.amountAtomic !== undefined && args.amountAtomic > withdrawalFee + proverTip
      ? args.amountAtomic
      : undefined
  const { tip, amountOut } = await quoteExecutorSwap(
    l1PublicClient(page.config),
    { chainId: BigInt(page.config.l1ChainId) },
    deployment,
    {
      amount: exact ?? REFERENCE_AMOUNT,
      proverTip,
      fee: withdrawalFee,
      recipient: args.recipient ?? REFERENCE_RECIPIENT,
    },
  )
  return {
    fee: executorRouteFee(rail, proverTip, tip),
    estimate:
      exact === undefined || amountOut === undefined
        ? undefined
        : { amountOut, decimals: DEFAULT_DECIMALS },
  }
}

/**
 * A swapped payout through the stablecoin withdrawal executor: the fee is its fee and the fixed tips, as on the direct
 * route, and the estimate is what the executor's swaps pay the recipient now.
 */
async function quoteStablecoinRoute(
  args: SwapArgs & { output: "DAI" | "USDC" | "USDT" },
  tuple: OxideEnvTuple,
  page: RouteQuoteReads,
): Promise<SwapQuote> {
  const proverTip = args.proverTip ?? 0n
  const executor = await withdrawalExecutor(page.chain, tuple, "stablecoin")
  const fee = routeFee(proverTip, executor)
  const exact =
    args.amountAtomic !== undefined && args.amountAtomic > fee.floorAtomic
      ? args.amountAtomic
      : undefined
  if (exact === undefined) return { fee }
  const daiForGas = args.daiForGas ?? 0n
  const { amountOut, gasOut } = await quoteStablecoinPayout(l1PublicClient(page.config), {
    executor: executor.address,
    token: requireTupleField(tuple, "token") as Address,
    output: args.output,
    daiForGas,
    amount: exact,
    proverTip,
    relayerTip: WITHDRAW_RELAYER_TIP,
    recipient: args.recipient ?? REFERENCE_RECIPIENT,
  })
  return {
    fee,
    estimate: {
      amountOut,
      decimals: stablecoinPayoutDecimals(args.output),
      ...(daiForGas > 0n ? { gasOut } : {}),
    },
  }
}

/**
 * The direct route: the typed amount lands, and the fee is the executor's fee plus the fixed tips.
 * Unavailable without an executor or once its read failed.
 */
export function directQuote(
  executor: QueryState<ExecutorTerms> | null,
  proverTip: bigint,
  amountAtomic: bigint | undefined,
): WithdrawalQuoteState {
  if (!executor || executor.status === "failed") return { status: "unavailable" }
  if (executor.status === "pending") return { status: "loading" }
  return {
    status: "ready",
    fee: routeFee(proverTip, executor.value),
    estimate: echoEstimate(amountAtomic),
  }
}
