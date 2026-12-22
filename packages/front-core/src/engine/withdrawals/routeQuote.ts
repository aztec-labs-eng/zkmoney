/** A withdrawal route's fee and estimate: read off its executor, or simulated for a swap. */
import { l1PublicClient, type PageChainConfig } from "../page/pageChain"
import type { QueryState } from "../runtime/query"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple, WithdrawalReceiveAsset } from "@obsidion/core/types"
import {
  stablecoinPayoutDecimals,
  executorPayoutAdapters,
  quoteExecutorSwap,
  quoteSwappedExecutorPayout,
  type RelayerTipEstimate,
} from "@obsidion/sdk"
import type { Address } from "viem"
import {
  executorRail,
  requireEthPayoutRail,
  type ExecutorRail,
  type MultiStepExecutorReads,
} from "./executorRail"

/** The DAI a route takes off the burn, priced live. */
export interface WithdrawalFee {
  /**
   * The protocol fee the burn's route on the MultiStepExecutor pays the fee jar.
   */
  withdrawalFee: bigint
  /** Who receives `withdrawalFee`. Absent when it names nobody. */
  feeBeneficiary?: Address
  /**
   * The flat tip the burn offers whoever finalizes the release on L1. Zero where the release pays
   * `swapRelayerTip` instead.
   */
  withdrawalRelayerTip: bigint
  /** DAI a swapping release on the MultiStepExecutor pays its relayer, priced from L1 gas. */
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
  output: WithdrawalReceiveAsset
  /** Absent prices the route alone, on a reference amount. */
  amountAtomic?: bigint
  /** Absent prices against a placeholder recipient. */
  recipient?: Address
  proverTip?: bigint
  /** DAI the executor swaps to ETH for the recipient. */
  daiForGas?: bigint
}
/** The page's reads a route's quote takes: its L1 client's config, and its executor read. */
export interface RouteQuoteReads {
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl" | "l1ChainId">
  chain: MultiStepExecutorReads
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
export interface ExecutorTerms {
  fee: bigint
  beneficiary?: Address
}

/** The whole fee at `proverTip` of a route that pays the flat relayer tip. */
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
 * Price the route that pays this withdrawal on `tuple`'s `MultiStepExecutor`: a stablecoin payout's
 * or ETH's. A deployment whose executor lacks the route's adapters refuses with `config.invalid`.
 * The fee is always answered: an amount the fee leaves nothing of gets its floor back without an
 * estimate, and no amount at all prices the route on a reference amount.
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
    if (!rail) throw new WalletError("config.invalid", `No ${output} payout for this deployment`)
    return quotePayoutOnExecutor({ ...args, output }, rail, page)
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
