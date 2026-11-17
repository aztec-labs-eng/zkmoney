/**
 * What a withdrawal's route costs and lands: the fee the executor and the tips take, and a swap
 * route's simulated output.
 */
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  SwapTipExceedsInputError,
  type RelayerTipEstimate,
  type SwapEscrowOutput,
  type SwapOnWithdrawSimulator,
  type WithdrawalExecutor,
} from "@obsidion/sdk"
import type { Address } from "viem"
import type { QueryState } from "./query"
import type { Service } from "./service"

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
  /** ETH the escrow's gas swap pays, wei. Absent without one. */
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
  /** DAI the escrow swaps to ETH for the recipient before its route. */
  daiForGas?: bigint
}
/** A new input holds this long first, so typing simulates only the amount it settles on. */
export const SWAP_DEBOUNCE_MS = 300

/** A floor that moves by less than this between quotes is kept: one cent of the wallet asset. */
export const FLOOR_SETTLE_ATOMIC = 10n ** 16n

/**
 * The floor a burn carries once a route has priced it. The burn is the typed amount plus the floor,
 * and the floor comes from pricing that very burn, so each quote could re-key the next; a swap tip
 * that jitters by atomic units (the simulator feeds the last tip into its gas estimate) would then
 * never settle. A move under {@link FLOOR_SETTLE_ATOMIC} keeps the floor the burn already carries;
 * an unpriced route keeps it too, so an unavailable state can settle instead of restarting the read.
 */
export function settledFloor(previous: bigint, learned: bigint | undefined): bigint {
  if (learned === undefined || previous === 0n) return learned ?? previous
  const delta = learned > previous ? learned - previous : previous - learned
  return delta < FLOOR_SETTLE_ATOMIC ? previous : learned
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

function routeFee(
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

/** What a swap simulation reads on a deployment. */
export interface SwapRouteReads {
  /** The swap-on-withdraw simulator over `tuple`'s escrow factory, executor and token. */
  swapSimulator(
    tuple: OxideEnvTuple,
  ): Pick<Service<Pick<SwapOnWithdrawSimulator, "simulate">>, "ready">
  /** The terms of the executor `tuple`'s burns pay. */
  executor(tuple: OxideEnvTuple): Promise<ExecutorTerms>
}

/**
 * Simulate the swap oxide's relayer will run for this withdrawal on `tuple`'s deployment and price
 * its tip off that. The fee is always answered: an amount the fee leaves nothing of gets its floor
 * back without an estimate, and no amount at all prices the route on a reference amount.
 */
export async function simulateSwapRoute(
  args: SwapArgs,
  tuple: OxideEnvTuple,
  reads: SwapRouteReads,
): Promise<SwapQuote> {
  const simulator = await reads.swapSimulator(tuple).ready()
  const proverTip = args.proverTip ?? 0n
  const daiForGas = args.daiForGas ?? 0n
  const executor = await reads.executor(tuple)
  const withdrawalFee = executor.fee
  const fee = (tip: RelayerTipEstimate): WithdrawalFee => routeFee(proverTip, executor, tip)
  // An amount the withdrawal's fee, its tips and the gas swap consume cannot be simulated; price
  // the route instead.
  const exact =
    args.amountAtomic !== undefined &&
    args.amountAtomic > withdrawalFee + WITHDRAW_RELAYER_TIP + proverTip + daiForGas
      ? args.amountAtomic
      : undefined
  try {
    const simulation = await simulator.simulate({
      output: args.output,
      amount: exact ?? REFERENCE_AMOUNT,
      deductions: { withdrawalFee, withdrawalRelayerTip: WITHDRAW_RELAYER_TIP, proverTip },
      recipient: args.recipient ?? REFERENCE_RECIPIENT,
      daiForGas,
    })
    return {
      fee: fee(simulation),
      estimate:
        exact === undefined
          ? undefined
          : {
              amountOut: simulation.amountOut,
              decimals: simulation.decimals,
              ...(daiForGas > 0n ? { gasOut: simulation.gasOut } : {}),
            },
    }
  } catch (err) {
    if (err instanceof SwapTipExceedsInputError) return { fee: fee(err.tip) }
    throw err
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

/**
 * The atomic floor an amount has to clear to leave anything behind: the executor's fee, the withdrawal
 * relayer tip and the prover tip on any route, plus the relayer tip a swap commits to, so `planSwapOnWithdraw`
 * has something left to swap. Zero until the route is priced — the form then only applies its own
 * minimum, and a too-small swap would still be caught at plan time.
 */
export function swapFloorAtomic(state: WithdrawalQuoteState): bigint {
  return state.fee?.floorAtomic ?? 0n
}

/** True when the relayer tip would eat more than a fifth of the amount. */
export function swapTipIsHigh(state: WithdrawalQuoteState, amountAtomic?: bigint): boolean {
  return (
    state.fee !== undefined &&
    amountAtomic !== undefined &&
    amountAtomic > 0n &&
    state.fee.swapRelayerTip * 5n > amountAtomic
  )
}
