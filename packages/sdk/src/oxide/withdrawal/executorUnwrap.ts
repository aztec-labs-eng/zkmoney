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
import { withdrawalRecoveryChunks } from "./plainWithdrawal.js"

export const EXECUTOR_UNWRAP_ADAPTERS = ["weth"] as const

export const EXECUTOR_UNWRAP_BRIDGE = "weth"

export interface ExecutorRouteDeployment {
  executor: MultiStepExecutor
  portal: Address
  token: Address
  feeJar: Address
}

export interface ExecutorUnwrapArgs {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  fee: bigint
  recipient: Address
  recovery: { salt: Fr; account: Address }
  nonce: Hex
}

export interface ExecutorUnwrap {
  operation: WithdrawOperation
  payload: MultiStepPayload
}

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

export interface ExecutorUnwrapQuote {
  tip: RelayerTipEstimate & { routeGas: bigint }
  amountOut?: bigint
}

const SIMULATION_TIP = 1n

export async function quoteExecutorUnwrap(
  client: QuoteClient,
  eth: EthUsdSource,
  deployment: ExecutorRouteDeployment,
  args: { amount: bigint; proverTip: bigint; fee: bigint; recipient: Address },
): Promise<ExecutorUnwrapQuote> {
  const executed = args.amount - args.proverTip
  const route = compileExecutorUnwrap(deployment, args.recipient)
  const least = args.fee + SIMULATION_TIP + 1n
  const weth = { kind: "feed", feed: ethUsdFeedOf(eth), decimals: 18 } as const
  const tip = await routeTip(client, eth, weth, () =>
    simulateExecutorRoute(
      client,
      { executor: getAddress(deployment.executor.address) },
      deployment,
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

export interface ExecutorUnwrapRoute {
  recipient: Address
  fee: bigint
}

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

function compileExecutorUnwrap(
  { executor, token }: ExecutorRouteDeployment,
  recipient: Address,
): CompiledRoute {
  const weth = wethSteps({ address: executorAdapter(executor, "weth"), weth: token })
  return withdrawalRoute({ token }).remainder((lane) => lane.step(weth.unwrap()).to(recipient))
}
