/**
 * A withdrawal of wrapped ether as ETH on the deployment's `MultiStepExecutor`: the release pays
 * the relayer its tip and the fee jar the protocol fee in WETH, then unwraps the rest and pays it
 * to the recipient, in one L1 transaction. A recipient that refuses ETH reverts the release, and
 * the recovery account can then `recover` the WETH.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import {
  decodeMultiStepPayload,
  wethSteps,
  withdrawalRoute,
  type CompiledRoute,
  type MultiStepPayload,
} from "@obsidion/l1-contracts/multi_step/index.js"
import { WethAdapterAbi } from "@obsidion/l1-contracts/artifacts.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { decodeFunctionData, getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import { executorAdapter } from "../holdings/holdingDeployment.js"
import { routeTip, simulateExecutorRoute, type QuoteClient } from "../holdings/moveQuote.js"
import { MOVE_RECOVERY_CHUNKS } from "../holdings/moveRoute.js"
import type { RelayerTipEstimate } from "../tip/l1OperationQuote.js"
import { ethUsdFeedOf, type EthUsdSource } from "../tip/tipQuote.js"
import { withdrawalRecoveryChunks } from "./walletWithdrawals.js"

/** The executor's adapters the unwrap calls. */
export const EXECUTOR_UNWRAP_ADAPTERS = ["weth"] as const

/** The key of the one bridge whose token the adapter unwraps: wrapped ether's. */
export const EXECUTOR_UNWRAP_BRIDGE = "weth"

/** Where a burn's route runs: the deployment's executor, and the bridge the burn leaves. */
export interface ExecutorRouteDeployment {
  executor: MultiStepExecutor
  portal: Address
  /** The token the portal holds, which the executor is paid in. */
  token: Address
  /** What the protocol fee pays: the manifest's `fees.jar`. */
  feeJar: Address
}

export interface ExecutorUnwrapArgs {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  /** The release's tip, in WETH. */
  relayerTip: bigint
  /** The protocol fee, in WETH. */
  fee: bigint
  recipient: Address
  /** Who may take the burn back with `MultiStepExecutor.recover`. */
  recovery: { salt: Fr; account: Address }
  /** What the salt derives from; the burn's memo carries it. */
  nonce: Hex
}

export interface ExecutorUnwrap {
  operation: WithdrawOperation
  payload: MultiStepPayload
}

/**
 * The burn to the executor that pays `recipient` in ETH. Throws `move.routeTooLong` when its
 * recovery data takes more than a sponsored withdrawal's budget.
 */
export function buildExecutorUnwrap(
  deployment: ExecutorRouteDeployment,
  args: ExecutorUnwrapArgs,
): ExecutorUnwrap {
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    feePoolCut: { amount: args.fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: compileExecutorUnwrap(deployment, args.recipient),
    recipient: EthAddress.fromString(args.recipient),
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    recoveryMemo: encodeWithdrawalMemo({ executorUnwrap: { nonce: args.nonce } }),
  })
  const chunks = withdrawalRecoveryChunks(operation)
  if (chunks > MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "move.routeTooLong",
      `the unwrap's recovery data takes ${chunks} chunks, over ${MOVE_RECOVERY_CHUNKS}`,
    )
  }
  return { operation, payload: decodeMultiStepPayload(operation.userPayload) }
}

/** What a withdrawal of `amount` as ETH pays the relayer and the recipient. */
export interface ExecutorUnwrapQuote {
  tip: RelayerTipEstimate & { routeGas: bigint }
  /** The ETH the recipient gets, wei. Absent when the tips and the fee leave nothing. */
  amountOut?: bigint
}

/** The release tip the simulation pays: nonzero, so the measured gas counts the tip's transfer. */
const SIMULATION_TIP = 1n

/**
 * Prices a withdrawal of `amount` as ETH: the release's tip, by simulating the fee's transfer and
 * the unwrap to `recipient`, then the ETH left after the tips and the fee. Throws
 * `move.routeUnread` when a read fails or the simulation reverts, as it does for a recipient that
 * refuses ETH.
 */
export async function quoteExecutorUnwrap(
  client: QuoteClient,
  eth: EthUsdSource,
  deployment: ExecutorRouteDeployment,
  args: { amount: bigint; proverTip: bigint; fee: bigint; recipient: Address },
): Promise<ExecutorUnwrapQuote> {
  const executed = args.amount - args.proverTip
  const route = compileExecutorUnwrap(deployment, args.recipient)
  // The route's gas does not depend on its amount, so an amount the fee would swallow is priced on
  // one the fee and the simulated tip leave some of, and reads as fees that leave nothing.
  const least = args.fee + SIMULATION_TIP + 1n
  // WETH is worth ETH, so the tip is priced off the ETH feed alone.
  const weth = { kind: "feed", feed: ethUsdFeedOf(eth), decimals: 18 } as const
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
  const spent = tip.relayerTip + args.fee
  return spent >= executed ? { tip } : { tip, amountOut: executed - spent }
}

/** What an executor unwrap's payload names, read back on a device that did not make it. */
export interface ExecutorUnwrapRoute {
  recipient: Address
  /** The protocol fee the payload pays the fee jar, in WETH. */
  fee: bigint
}

/**
 * The unwrap a payload runs: it pays `feeJar` at most one transfer, the protocol fee, and
 * everything the tips and that fee leave goes through one `unwrapWeth` to the recipient. Anything
 * else reads as no unwrap.
 */
export function decodeExecutorUnwrap(
  payload: MultiStepPayload,
  feeJar: Address | undefined,
): ExecutorUnwrapRoute | undefined {
  const [unwrap, ...more] = payload.steps
  const [fee, ...others] = payload.transfers
  if (!unwrap || more.length > 0 || others.length > 0) return undefined
  if (fee && !(feeJar && isAddressEqual(getAddress(fee.recipient), feeJar))) return undefined
  try {
    const call = decodeFunctionData({ abi: WethAdapterAbi, data: unwrap.data })
    if (call.functionName !== "unwrapWeth") return undefined
    return { recipient: getAddress(call.args[1]), fee: fee?.amount ?? 0n }
  } catch {
    return undefined
  }
}

/** The route the remainder runs: the unwrap, paid to `recipient`. */
function compileExecutorUnwrap(
  { executor, token }: ExecutorRouteDeployment,
  recipient: Address,
): CompiledRoute {
  const weth = wethSteps({ address: executorAdapter(executor, "weth"), weth: token })
  return withdrawalRoute({ token }).remainder((lane) => lane.step(weth.unwrap()).to(recipient))
}
