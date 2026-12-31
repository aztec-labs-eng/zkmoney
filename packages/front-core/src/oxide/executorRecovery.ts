/**
 * The exit of a withdrawal whose release cannot pay: a route on the `MultiStepExecutor`. The burn's
 * recovery account signs the executor's `recover`, which releases the withdrawal itself and pays its
 * DAI to `target`. Any account can submit it; the connected wallet pays the gas. The signature
 * carries a short deadline, since it is submitted at once.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { decodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { buildMultiStepRecoverCall, type BurnRecovery } from "@obsidion/sdk"
import { hexToBytes, type Address, type Hex } from "viem"
import { logger } from "../utils/logger"
import { WalletError } from "../engine/errors"
import { refundEscrow } from "../engine/withdrawals/refundEscrow"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import { executorRecoveryNonce } from "../core/services/bridge/withdrawalPhases"
import type { Withdrawals } from "../engine/withdrawals/withdrawals"

/** How long a recovery signature stays valid after signing, in chain seconds. */
export const RECOVERY_DEADLINE_S = 60n * 60n

/** How a recovery's transaction reaches L1. */
export interface RecoveryChannel {
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  /** False on a reverted transaction. */
  waitForReceipt: (hash: Hex) => Promise<boolean>
}

export interface ExecutorRecoveryDeps {
  record: WithdrawalRecord
  /** The burn's release arguments, from its recovery data. */
  release: () => Promise<WithdrawArgs>
  /** The account and salt the payload's `recoveryCommitment` must open to. */
  recovery: BurnRecovery
  /** The recovery account's signature over `digest`. */
  signAccount: (account: Address, digest: Hex) => Promise<Hex>
  /** Where the DAI goes. */
  target: Address
  chainId: number
  /** Latest L1 block timestamp in seconds: the executor checks the deadline against `block.timestamp`. */
  chainNow: () => Promise<bigint>
  channel: RecoveryChannel
  store: Pick<Withdrawals, "apply">
}

/** Whether `recovery`'s account and salt open `recoveryCommitment`. */
export function opensRecoveryCommitment(
  { salt, account }: BurnRecovery,
  recoveryCommitment: Hex,
): boolean {
  const opens = deriveRecoveryCommitment(salt, EthAddress.fromString(account)).toString()
  return opens.toLowerCase() === recoveryCommitment.toLowerCase()
}

/** Whether `recovery` opens the commitment `record` holds: its refund escrow's, else its stored release's. */
export function opensRecordRecovery(record: WithdrawalRecord, recovery: BurnRecovery): boolean {
  const held = refundEscrow(record)?.recoveryCommitment ?? storedRecoveryCommitment(record)
  return held !== undefined && opensRecoveryCommitment(recovery, held)
}

function storedRecoveryCommitment(record: WithdrawalRecord): Hex | undefined {
  if (!executorRecoveryNonce(record) || !record.finalizationRequest) return undefined
  const request = Buffer.from(hexToBytes(record.finalizationRequest))
  return decodeMultiStepPayload(decodeFinalizationData(request).userPayload).recoveryCommitment
}

/** Send the DAI of a withdrawal on the `MultiStepExecutor` to `target`, signed by its recovery account. */
export async function runExecutorWithdrawalRecovery(deps: ExecutorRecoveryDeps): Promise<Hex> {
  const { record, recovery } = deps
  const { executor, portal } = record.deployment ?? {}
  if (!executorRecoveryNonce(record) || !executor || !portal) {
    throw new WalletError("invariant", `${record.localId} is not on the multi-step executor`)
  }
  const release = await deps.release()
  const { recoveryCommitment } = decodeMultiStepPayload(
    Buffer.from(hexToBytes(release.userPayload)),
  )
  if (!opensRecoveryCommitment(recovery, recoveryCommitment)) {
    throw new WalletError("withdraw.recoveryAccountMismatch", record.localId)
  }
  const call = await buildMultiStepRecoverCall({
    executor: executor as Address,
    portal: portal as Address,
    chainId: BigInt(deps.chainId),
    release,
    recoverySalt: recovery.salt.toString() as Hex,
    account: recovery.account,
    sign: (digest) => deps.signAccount(recovery.account, digest),
    recipient: deps.target,
    deadline: (await deps.chainNow()) + RECOVERY_DEADLINE_S,
  })
  logger.log(`[executorRecovery] recovering ${record.localId} → ${deps.target.slice(0, 10)}…`)
  const hash = await deps.channel.sendTransaction(call.to, call.data)
  if (!(await deps.channel.waitForReceipt(hash))) {
    throw new WalletError("tx.failed", `recovery transaction ${hash} reverted`)
  }
  await deps.store.apply(record.l2TxHash ?? record.localId, {
    type: "patch",
    fields: {
      phase: "recovered",
      recoveryTxHash: hash,
      recoveryTarget: deps.target,
      reorgEpoch: record.reorgEpoch,
    },
  })
  return hash
}
