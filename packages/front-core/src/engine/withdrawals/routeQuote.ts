/** A withdrawal route's fee and estimate: read off its executor, or simulated for a swap. */
import { l1PublicClient, type PageChainConfig } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"
import type { QueryState } from "../runtime/query"
import type { Service } from "../runtime/service"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  stablecoinPayoutDecimals,
  SwapTipExceedsInputError,
  quoteStablecoinPayout,
  type RelayerTipEstimate,
  type SwapEscrowOutput,
  type SwapOnWithdrawSimulator,
  type WithdrawalExecutor,
} from "@obsidion/sdk"
import type { Address } from "viem"
import { withdrawalExecutor, type ExecutorReads } from "./withdrawalFee"

/** The DAI a route takes off the burn, priced live. */
export interface WithdrawalFee {
  /** What the plain withdrawal executor keeps from the burn. */
  withdrawalFee: bigint
  /** Who the executor pays `withdrawalFee` to. Absent when it names nobody. */
  feeBeneficiary?: Address
  /** What the plain withdrawal executor pays whoever finalizes the release on L1. */
  withdrawalRelayerTip: bigint
  /** DAI the escrow commits to paying whoever runs the swap: 1.1x the relayer's simulated floor.
   *  Zero on the direct route, which runs no swap. */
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
  /** DAI the stablecoin withdrawal executor swaps to ETH for the recipient before its route. */
  daiForGas?: bigint
}
/** The page's reads a route's quote takes: its L1 client's config, and its executor and swap reads. */
export interface RouteQuoteReads {
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">
  chain: ExecutorReads & { swapSimulator(tuple: OxideEnvTuple): Service<SwapOnWithdrawSimulator> }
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

/** A route's whole fee at `proverTip`: the executor's fee, the tips, and a swap's relayer tip. */
export function routeFee(
  proverTip: bigint,
  { fee: withdrawalFee, beneficiary }: ExecutorTerms,
  tip?: RelayerTipEstimate,
): WithdrawalFee {
  const swapRelayerTip = tip?.relayerTip ?? 0n
  return {
    withdrawalFee,
    ...(beneficiary ? { feeBeneficiary: beneficiary } : {}),
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    swapRelayerTip,
    proverTip,
    floorAtomic: withdrawalFee + WITHDRAW_RELAYER_TIP + proverTip + swapRelayerTip,
  }
}

/**
 * Simulate the swap oxide's relayer will run for this withdrawal on `tuple`'s deployment and price
 * its tip off that. The fee is always answered: an amount the fee leaves nothing of gets its floor
 * back without an estimate, and no amount at all prices the route on a reference amount.
 */
export async function simulateSwapForTuple(
  args: SwapArgs,
  tuple: OxideEnvTuple,
  page: RouteQuoteReads,
): Promise<SwapQuote> {
  const { output } = args
  if (output !== "ETH") return quoteStablecoinRoute({ ...args, output }, tuple, page)
  const simulator = await page.chain.swapSimulator(tuple).ready()
  const proverTip = args.proverTip ?? 0n
  const executor = await withdrawalExecutor(page.chain, tuple, "plain")
  const withdrawalFee = executor.fee
  const fee = (tip: RelayerTipEstimate): WithdrawalFee => routeFee(proverTip, executor, tip)
  // An amount the withdrawal's fee and its tips consume cannot be simulated; price the route instead.
  const exact =
    args.amountAtomic !== undefined &&
    args.amountAtomic > withdrawalFee + WITHDRAW_RELAYER_TIP + proverTip
      ? args.amountAtomic
      : undefined
  try {
    const simulation = await simulator.simulate({
      output,
      amount: exact ?? REFERENCE_AMOUNT,
      deductions: { withdrawalFee, withdrawalRelayerTip: WITHDRAW_RELAYER_TIP, proverTip },
      recipient: args.recipient ?? REFERENCE_RECIPIENT,
    })
    return {
      fee: fee(simulation),
      estimate:
        exact === undefined
          ? undefined
          : { amountOut: simulation.amountOut, decimals: simulation.decimals },
    }
  } catch (err) {
    if (err instanceof SwapTipExceedsInputError) return { fee: fee(err.tip) }
    throw err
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
