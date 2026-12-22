import { l1PublicClient, type PageChainConfig } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"
import type { QueryState } from "../runtime/query"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  stablecoinPayoutDecimals,
  quoteExecutorSwap,
  quoteStablecoinPayout,
  type RelayerTipEstimate,
  type SwapEscrowOutput,
  type WithdrawalExecutor,
} from "@obsidion/sdk"
import type { Address } from "viem"
import {
  requireEthPayoutRail,
  type ExecutorRail,
  type MultiStepExecutorReads,
} from "./executorRail"
import { withdrawalExecutor, type ExecutorReads } from "./withdrawalFee"

export interface WithdrawalFee {
  withdrawalFee: bigint
  feeBeneficiary?: Address
  withdrawalRelayerTip: bigint
  swapRelayerTip: bigint
  proverTip: bigint
  floorAtomic: bigint
}

export interface SwapEstimate {
  amountOut: bigint
  decimals: number
  gasOut?: bigint
}

export interface WithdrawalQuoteState {
  status: "loading" | "ready" | "unavailable"
  fee?: WithdrawalFee
  estimate?: SwapEstimate
}

export interface SwapQuote {
  fee: WithdrawalFee
  estimate?: SwapEstimate
}

export type SwapArgs = {
  output: SwapEscrowOutput
  amountAtomic?: bigint
  recipient?: Address
  proverTip?: bigint
  daiForGas?: bigint
}
export interface RouteQuoteReads {
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl" | "l1ChainId">
  chain: ExecutorReads & MultiStepExecutorReads
}

const REFERENCE_AMOUNT = 1_000n * 10n ** 18n
const REFERENCE_RECIPIENT = "0x000000000000000000000000000000000000dEaD" as Address

const echoEstimate = (amountAtomic?: bigint): SwapEstimate | undefined =>
  amountAtomic !== undefined && amountAtomic > 0n
    ? { amountOut: amountAtomic, decimals: DEFAULT_DECIMALS }
    : undefined

export type ExecutorTerms = Pick<WithdrawalExecutor, "fee" | "beneficiary">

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

export async function simulateSwapForTuple(
  args: SwapArgs,
  tuple: OxideEnvTuple,
  page: RouteQuoteReads,
): Promise<SwapQuote> {
  const { output } = args
  if (output !== "ETH") return quoteStablecoinRoute({ ...args, output }, tuple, page)
  return quoteEthOnExecutor(args, await requireEthPayoutRail(page.chain, tuple), page)
}

async function quoteEthOnExecutor(
  args: SwapArgs,
  { deployment, fee: withdrawalFee }: ExecutorRail,
  page: RouteQuoteReads,
): Promise<SwapQuote> {
  const proverTip = args.proverTip ?? 0n
  const fee = ({ relayerTip }: RelayerTipEstimate): WithdrawalFee => ({
    withdrawalFee,
    feeBeneficiary: deployment.feeJar,
    withdrawalRelayerTip: 0n,
    swapRelayerTip: relayerTip,
    proverTip,
    floorAtomic: withdrawalFee + proverTip + relayerTip,
  })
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
    fee: fee(tip),
    estimate:
      exact === undefined || amountOut === undefined
        ? undefined
        : { amountOut, decimals: DEFAULT_DECIMALS },
  }
}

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
