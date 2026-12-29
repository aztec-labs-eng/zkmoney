/**
 * The exit of a withdrawal whose release cannot pay: a swapped payout on the stablecoin withdrawal executor, or a
 * route on the `MultiStepExecutor`. The burn's recovery account signs the executor's `recover`, which releases the
 * withdrawal itself and pays its DAI to `target`. Any account can submit it; the connected wallet pays the gas. The
 * signature carries a short deadline, since it is submitted at once.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import { decodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { decodeStablecoinWithdrawalPayload } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import {
  buildMultiStepRecoverCall,
  buildStablecoinWithdrawalRecoverCall,
  type SwapRecovery,
} from "@obsidion/sdk"
import { hexToBytes, type Address, type Hex } from "viem"
import { logger } from "../utils/logger"
import { WalletError } from "../engine/errors"
import { escrowLeg, refundEscrow } from "../core/services/bridge/escrowLeg"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import { executorRecoveryNonce } from "../core/services/bridge/withdrawalPhases"
import type { Withdrawals } from "../engine/withdrawals/withdrawals"
import { SWAP_ESCROW_RECOVERY_DEADLINE_S, type SwapEscrowExitChannel } from "./swapEscrowRecovery"

export interface StablecoinPayoutRecoveryDeps {
  record: WithdrawalRecord
  /** The burn's release arguments, from its recovery data. */
  release: () => Promise<WithdrawArgs>
  /** The account and salt the payout's `recoveryCommitment` must open to. */
  recovery: SwapRecovery
  /** The recovery account's signature over `digest`. */
  signAccount: (account: Address, digest: Hex) => Promise<Hex>
  /** Where the DAI goes. */
  target: Address
  chainId: number
  /** Latest L1 block timestamp in seconds: the executor checks the deadline against `block.timestamp`. */
  chainNow: () => Promise<bigint>
  channel: SwapEscrowExitChannel
  store: Pick<Withdrawals, "apply">
}

/** Whether `recovery` opens the commitment `record` holds: its escrow's, else its stored release's. */
export function opensRecordRecovery(record: WithdrawalRecord, recovery: SwapRecovery): boolean {
  const held = recordRecoveryCommitment(record)
  const opens = deriveRecoveryCommitment(recovery.salt, EthAddress.fromString(recovery.account))
  return held !== undefined && opens.toString().toLowerCase() === held.toLowerCase()
}

function recordRecoveryCommitment(record: WithdrawalRecord): Hex | undefined {
  const escrow = refundEscrow(record) ?? escrowLeg(record)
  if (escrow) return escrow.recoveryCommitment
  const decode = executorRecoveryNonce(record)
    ? decodeMultiStepPayload
    : record.stablecoinPayout && decodeStablecoinWithdrawalPayload
  if (!decode || !record.finalizationRequest) return undefined
  const request = Buffer.from(hexToBytes(record.finalizationRequest))
  return decode(decodeFinalizationData(request).userPayload).recoveryCommitment
}

/** Send the payout's DAI to `target`, signed by its recovery account. */
export async function runStablecoinPayoutRecovery(
  deps: StablecoinPayoutRecoveryDeps,
): Promise<Hex> {
  const executor = deps.record.deployment?.executor as Address | undefined
  if (!deps.record.stablecoinPayout || !executor) {
    throw new WalletError("invariant", `${deps.record.localId} is not a stablecoin payout`)
  }
  return await recoverRelease(deps, {
    recoveryCommitment: (release) =>
      decodeStablecoinWithdrawalPayload(Buffer.from(hexToBytes(release.userPayload)))
        .recoveryCommitment,
    call: (args) => buildStablecoinWithdrawalRecoverCall({ ...args, executor }),
  })
}

/** Send the DAI of a withdrawal on the `MultiStepExecutor` to `target`, signed by its recovery account. */
export async function runExecutorWithdrawalRecovery(
  deps: StablecoinPayoutRecoveryDeps,
): Promise<Hex> {
  const { executor, portal } = deps.record.deployment ?? {}
  if (!executorRecoveryNonce(deps.record) || !executor || !portal) {
    throw new WalletError("invariant", `${deps.record.localId} is not on the multi-step executor`)
  }
  return await recoverRelease(deps, {
    recoveryCommitment: (release) =>
      decodeMultiStepPayload(Buffer.from(hexToBytes(release.userPayload))).recoveryCommitment,
    call: (args) =>
      buildMultiStepRecoverCall({
        ...args,
        executor: executor as Address,
        portal: portal as Address,
      }),
  })
}

/** What one executor's `recover` reads: the recovery commitment its payload holds, and its call. */
interface ExecutorRecover {
  recoveryCommitment: (release: WithdrawArgs) => Hex
  call: (args: {
    chainId: bigint
    release: WithdrawArgs
    recoverySalt: Hex
    account: Address
    sign: (digest: Hex) => Promise<Hex>
    recipient: Address
    deadline: bigint
  }) => Promise<{ to: Address; data: Hex }>
}

async function recoverRelease(
  deps: StablecoinPayoutRecoveryDeps,
  executor: ExecutorRecover,
): Promise<Hex> {
  const { record, recovery } = deps
  const release = await deps.release()
  const opens = deriveRecoveryCommitment(recovery.salt, EthAddress.fromString(recovery.account))
  if (opens.toString().toLowerCase() !== executor.recoveryCommitment(release).toLowerCase()) {
    throw new WalletError("withdraw.recoveryAccountMismatch", record.localId)
  }
  const call = await executor.call({
    chainId: BigInt(deps.chainId),
    release,
    recoverySalt: recovery.salt.toString() as Hex,
    account: recovery.account,
    sign: (digest) => deps.signAccount(recovery.account, digest),
    recipient: deps.target,
    deadline: (await deps.chainNow()) + SWAP_ESCROW_RECOVERY_DEADLINE_S,
  })
  logger.log(`[payoutRecovery] recovering ${record.localId} → ${deps.target.slice(0, 10)}…`)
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
