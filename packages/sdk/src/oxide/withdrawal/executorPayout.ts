/**
 * A withdrawal to its recipient on the deployment's `MultiStepExecutor`: the release pays the
 * relayer its tip, the fee jar the protocol fee and the recipient the rest, in the burned token.
 * No step runs, so the route has nothing that can fail.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import {
  withdrawalRoute,
  type CompiledRoute,
  type MultiStepPayload,
} from "@obsidion/l1-contracts/multi_step/index.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { getAddress, isAddressEqual, zeroAddress, type Address } from "viem"
import type { ExecutorRouteDeployment } from "./executorUnwrap.js"

/** Where a payout runs, and the protocol fee its payload pays the fee jar. */
export interface ExecutorPayoutRail {
  deployment: ExecutorRouteDeployment
  /** In the burned token's units. */
  fee: bigint
}

/**
 * The payout never fails, so nobody needs its `recover`: its recovery commits to the recipient
 * under a zero salt, which shows nothing the payload does not.
 */
const PAYOUT_RECOVERY_SALT = Fr.ZERO

/**
 * The burn to the executor that pays `recipient`. It offers `WITHDRAW_RELAYER_TIP`, and throws when
 * the tips and the fee leave the recipient nothing. Its memo is empty: the payload names it all.
 */
export function buildExecutorPayout(
  { deployment, fee }: ExecutorPayoutRail,
  burn: { from: AztecAddress; recipient: EthAddress; amount: bigint; proverTip: bigint },
): WithdrawOperation {
  const recipient = getAddress(burn.recipient.toString())
  assertPayoutRecipient(deployment.executor, recipient)
  const { operation } = buildMultiStepWithdrawal({
    from: burn.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: burn.amount,
    proverTip: burn.proverTip,
    relayerTip: WITHDRAW_RELAYER_TIP,
    feePoolCut: { amount: fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: compileExecutorPayout(deployment, recipient),
    recoveryAccount: burn.recipient,
    recoverySalt: PAYOUT_RECOVERY_SALT,
  })
  return operation
}

/**
 * The user payload a payout to `recipient` commits to, whatever its amount. An email link's proof
 * binds it before the burn is planned.
 */
export function executorPayoutUserPayload(rail: ExecutorPayoutRail, recipient: EthAddress): Buffer {
  return buildExecutorPayout(rail, {
    from: AztecAddress.ZERO,
    recipient,
    amount: rail.fee + WITHDRAW_RELAYER_TIP + 1n,
    proverTip: 0n,
  }).userPayload
}

/**
 * Throws `withdraw.addressBlocked` when `recipient` is the executor or one of its adapters: anyone
 * can take what a release leaves there.
 */
export function assertPayoutRecipient(executor: MultiStepExecutor, recipient: Address): void {
  const contracts = [executor.address, ...Object.values(executor.adapters)]
  if (contracts.some((contract) => isAddressEqual(getAddress(contract), recipient))) {
    throw new WalletError("withdraw.addressBlocked", `${recipient} is the executor or its adapter`)
  }
}

/** What a payout's payload names, read back on a device that did not make it. */
export interface ExecutorPayoutRoute {
  recipient: Address
  /** The protocol fee the payload pays the fee jar. */
  fee: bigint
}

/**
 * The payout a payload runs: at most one transfer, the protocol fee to `feeJar`, and no step, so
 * the rest goes to the recipient. Anything else reads as no payout.
 */
export function decodeExecutorPayout(
  payload: MultiStepPayload,
  feeJar: Address | undefined,
): ExecutorPayoutRoute | undefined {
  const [fee, ...others] = payload.transfers
  const recipient = getAddress(payload.remainderRecipient)
  if (payload.steps.length > 0 || others.length > 0 || recipient === zeroAddress) return undefined
  if (fee && !(feeJar && isAddressEqual(getAddress(fee.recipient), feeJar))) return undefined
  return { recipient, fee: fee?.amount ?? 0n }
}

function compileExecutorPayout(
  { token }: ExecutorRouteDeployment,
  recipient: Address,
): CompiledRoute {
  return withdrawalRoute({ token }).remainder((lane) => lane.to(recipient))
}
