/**
 * A withdrawal of wrapped ether to another chain on the deployment's `MultiStepExecutor`: the
 * release pays the protocol fee to the fee jar, then deposits the rest of the WETH on Across, whose
 * relayer pays the recipient ETH on a chain of {@link ACROSS_ETH_OUTPUTS}, in one L1 transaction. An unfilled deposit refunds its WETH on L1 to `refundTo`. A release that reverts
 * leaves the WETH for the recovery account to `recover`.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WalletError } from "@obsidion/core/errors"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import { ACROSS_FILL_DEADLINE_OFFSET } from "@obsidion/app-client/quotes/providers/across.js"
import {
  fetchAcrossLimits,
  fetchAcrossSuggestedFees,
} from "@obsidion/app-client/quotes/providers/across_api.js"
import {
  adapters,
  decodeMultiStepPayload,
  withdrawalRoute,
  type CompiledRoute,
} from "@obsidion/l1-contracts/multi_step/index.js"
import type { MultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { AcrossAdapterAbi } from "@obsidion/l1-contracts/artifacts.js"
import { decodeFunctionData, getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import { executorAdapter } from "../holdings/holdingDeployment.js"
import { routeTip, simulateExecutorRoute, type QuoteClient } from "../holdings/moveQuote.js"
import { MOVE_RECOVERY_CHUNKS } from "../holdings/moveRoute.js"
import { ethUsdFeedOf, type EthUsdSource } from "../tip/tipQuote.js"
import type { ExecutorRouteDeployment, ExecutorUnwrap } from "./executorUnwrap.js"
import { withdrawalRecoveryChunks } from "./plainWithdrawal.js"

/** The executor's adapters an ether withdrawal to another chain calls. */
export const EXECUTOR_ETH_BRIDGE_ADAPTERS = ["across"] as const

/**
 * Wrapped ether on each chain whose gas coin is ETH, by chain id: the deposit's output token. Across
 * unwraps it and pays ETH to a recipient with no code, and the WETH to a contract.
 */
export const ACROSS_ETH_OUTPUTS: Readonly<Record<number, Address>> = {
  10: "0x4200000000000000000000000000000000000006",
  480: "0x4200000000000000000000000000000000000006",
  4326: "0x4200000000000000000000000000000000000006",
  4663: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
  8453: "0x4200000000000000000000000000000000000006",
  42161: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
}

/** Wrapped ether has 18 decimals on L1 and on every chain of {@link ACROSS_ETH_OUTPUTS}. */
const ETH_DECIMALS = 18

/** Covers a rise in Across's gas cost between the quote and the release. */
const ACROSS_GAS_FEE_MARGIN = 2n

/** The deposit's output token on `chainId`; throws where Across pays no ether out. */
export function acrossEthOutput(chainId: number): Address {
  const output = ACROSS_ETH_OUTPUTS[chainId]
  if (!output) throw new WalletError("config.invalid", `Across pays no ether on chain ${chainId}`)
  return getAddress(output)
}

/** Where an ether withdrawal lands, and what Across keeps of it. */
export interface ExecutorEthBridgeTerms {
  chainId: number
  /** Where Across pays on `chainId`. */
  recipient: Address
  /** WETH Across keeps: its percentage fee and its gas fee, with margin. */
  acrossFee: bigint
  /** Who Across refunds the WETH to on L1 when no relayer fills the deposit. */
  refundTo: Address
}

export interface ExecutorEthBridgeArgs extends ExecutorEthBridgeTerms {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  /** The release's tip, in WETH. */
  relayerTip: bigint
  /** The protocol fee the fee jar takes, in WETH. */
  fee: bigint
  /** Who may take the burn back with `MultiStepExecutor.recover`. */
  recovery: { salt: Fr; account: Address }
  /** What the salt derives from; the burn's memo carries it. */
  nonce: Hex
}

/**
 * The burn to the executor that deposits the rest to Across. Throws `move.routeTooLong` when its
 * recovery data takes more than a sponsored withdrawal's budget.
 */
export function buildExecutorEthBridge(
  deployment: ExecutorRouteDeployment,
  args: ExecutorEthBridgeArgs,
): ExecutorUnwrap {
  if (BigInt(args.refundTo) === 0n) {
    throw new Error("buildExecutorEthBridge: the refund address must be nonzero")
  }
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    feePoolCut: { amount: args.fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: compileExecutorEthBridge(deployment, args),
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    recoveryMemo: encodeWithdrawalMemo({ executorBridge: { nonce: args.nonce } }),
  })
  const chunks = withdrawalRecoveryChunks(operation)
  if (chunks > MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "move.routeTooLong",
      `the bridge-out's recovery data takes ${chunks} chunks, over ${MOVE_RECOVERY_CHUNKS}`,
    )
  }
  return { operation, payload: decodeMultiStepPayload(operation.userPayload) }
}

/** What an ether withdrawal of `amount` to another chain pays the relayer, Across and the recipient. */
export interface ExecutorEthBridgeQuote {
  tip: Awaited<ReturnType<typeof routeTip>>
  acrossFee: bigint
  /** Across's own estimate of its fill after the release, seconds. */
  fillSeconds: number
  /** The ETH the recipient gets, wei. Absent when the fees leave nothing. */
  amountOut?: bigint
}

/** Where a simulated route sends and refunds what it deposits; only nonzero matters. */
const SIMULATION_ADDRESS: Address = `0x${"0b".repeat(20)}`

/** The release tip the simulation pays: nonzero, so the measured gas counts the tip's transfer. */
const SIMULATION_TIP = 1n

/**
 * Prices an ether withdrawal of `amount` to `chainId`: Across's fee, then the release's tip, by
 * simulating the fee's transfer and the deposit, then what is left after both and the protocol fee.
 * Throws `withdraw.bridgeOutOfRange` when the deposit is outside what Across takes, with
 * `data.least` or `data.most` the burn that fits, `bridge.quoteFailed` when Across has no route,
 * and `move.routeUnread` when a read fails or the simulation reverts.
 */
export async function quoteExecutorEthBridge(
  client: QuoteClient,
  eth: EthUsdSource,
  deployment: ExecutorRouteDeployment,
  args: {
    chainId: number
    amount: bigint
    proverTip: bigint
    fee: bigint
    acrossApiUrl?: string
  },
): Promise<ExecutorEthBridgeQuote> {
  const executed = args.amount - args.proverTip
  const across = {
    inputToken: deployment.token,
    outputToken: acrossEthOutput(args.chainId),
    destinationChainId: args.chainId,
  }
  const api = { baseUrl: args.acrossApiUrl }
  const limits = await fetchAcrossLimits(across, api)
  if (!limits) {
    throw new WalletError("bridge.quoteFailed", `Across has no ether route to ${args.chainId}`)
  }
  // Across's percentage fee is priced on the deposit before the release's tip, a little more than
  // it gets, so the fee covers it. An amount under Across's least is priced at the least, and
  // refused below with what it takes.
  const before = executed > args.fee ? executed - args.fee : 0n
  const fees = await fetchAcrossSuggestedFees(
    { ...across, amount: before > limits.minDeposit ? before : limits.minDeposit },
    api,
  )
  if (!fees) {
    throw new WalletError("bridge.quoteFailed", `Across has no ether route to ${args.chainId}`)
  }
  if (fees.inputDecimals !== ETH_DECIMALS || fees.outputDecimals !== ETH_DECIMALS) {
    throw new WalletError(
      "bridge.quoteFailed",
      `Across prices ether to ${args.chainId} off 18 decimals`,
    )
  }
  const acrossFee =
    fees.totalRelayFee - fees.relayerGasFee + ACROSS_GAS_FEE_MARGIN * fees.relayerGasFee
  const route = compileExecutorEthBridge(deployment, {
    chainId: args.chainId,
    recipient: SIMULATION_ADDRESS,
    acrossFee,
    refundTo: SIMULATION_ADDRESS,
  })
  // The route's gas does not depend on its amount, so an amount the fees would swallow is priced
  // on one they leave some of, and reads as fees that leave nothing.
  const least = args.fee + acrossFee + SIMULATION_TIP + 1n
  const weth = { kind: "feed", feed: ethUsdFeedOf(eth), decimals: ETH_DECIMALS } as const
  const tip = await routeTip(client, eth, weth, () =>
    simulateExecutorRoute(
      client,
      { executor: getAddress(deployment.executor.address) },
      deployment,
      // The payload holds the fee's transfer to the fee jar ahead of the route's.
      {
        ...route,
        transfers: [{ amount: args.fee, recipient: deployment.feeJar }, ...route.transfers],
      },
      { executed: executed > least ? executed : least, relayerTip: SIMULATION_TIP },
    ),
  )
  const spent = args.proverTip + tip.relayerTip + args.fee
  const deposit = args.amount - spent
  const quoted = { tip, acrossFee, fillSeconds: fees.estimatedFillTimeSec }
  if (deposit <= acrossFee) return quoted
  if (deposit < fees.minDeposit) {
    throw new WalletError(
      "withdraw.bridgeOutOfRange",
      `deposit ${deposit} under ${fees.minDeposit}`,
      {
        data: { least: (fees.minDeposit + spent).toString() },
      },
    )
  }
  if (deposit > fees.maxDeposit) {
    throw new WalletError(
      "withdraw.bridgeOutOfRange",
      `deposit ${deposit} over ${fees.maxDeposit}`,
      {
        data: { most: (fees.maxDeposit + spent).toString() },
      },
    )
  }
  return { ...quoted, amountOut: deposit - acrossFee }
}

/** What an executor's ether bridge-out names, read back on a device that did not make it. */
export interface ExecutorEthBridgeRoute extends ExecutorEthBridgeTerms {
  /** The protocol fee the payload pays the fee jar, in WETH. */
  fee: bigint
}

/**
 * The ether bridge-out a payload runs: at most one transfer, the protocol fee to `feeJar`, then one
 * Across deposit of WETH for the wrapped ether of a chain in {@link ACROSS_ETH_OUTPUTS}. Anything else
 * reads as no ether bridge-out.
 */
export function decodeExecutorEthBridge(
  payload: MultiStepPayload,
  feeJar: Address | undefined,
): ExecutorEthBridgeRoute | undefined {
  const [deposit, ...more] = payload.steps
  const [fee, ...others] = payload.transfers
  if (!deposit || more.length > 0 || others.length > 0) return undefined
  if (fee && !(feeJar && isAddressEqual(getAddress(fee.recipient), feeJar))) return undefined
  try {
    const call = decodeFunctionData({ abi: AcrossAdapterAbi, data: deposit.data })
    if (call.functionName !== "acrossDeposit") return undefined
    const [args] = call.args
    const chainId = Number(args.destinationChainId)
    const output = ACROSS_ETH_OUTPUTS[chainId]
    if (!output || !isAddressEqual(getAddress(args.outputToken), output)) return undefined
    return {
      chainId,
      recipient: getAddress(args.recipient),
      acrossFee: args.fee,
      refundTo: getAddress(args.depositor),
      fee: fee?.amount ?? 0n,
    }
  } catch {
    return undefined
  }
}

/** The route the remainder runs: the deposit to Across, for the recipient on the terms' chain. */
function compileExecutorEthBridge(
  { executor, token }: ExecutorRouteDeployment,
  terms: ExecutorEthBridgeTerms,
): CompiledRoute {
  const { across } = adapters({
    chainId: 1n,
    configs: { across: { address: executorAdapter(executor, "across") } },
  })
  const deposit = across.deposit({
    inputToken: token,
    destinationChainId: BigInt(terms.chainId),
    outputToken: acrossEthOutput(terms.chainId),
    outputDecimals: ETH_DECIMALS,
    recipient: terms.recipient,
    fee: terms.acrossFee,
    refundTo: terms.refundTo,
    fillDeadlineOffset: ACROSS_FILL_DEADLINE_OFFSET,
  })
  return withdrawalRoute({ token }).remainder((lane) => lane.end(deposit))
}
