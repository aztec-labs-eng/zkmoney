import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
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
import type { WithdrawalRecord } from "../core/services/bridge/types"
import { executorRecoveryNonce } from "../core/services/bridge/withdrawalPhases"
import type { Withdrawals } from "../engine/withdrawals/withdrawals"
import { SWAP_ESCROW_RECOVERY_DEADLINE_S, type SwapEscrowExitChannel } from "./swapEscrowRecovery"

export interface StablecoinPayoutRecoveryDeps {
  record: WithdrawalRecord
  release: () => Promise<WithdrawArgs>
  recovery: SwapRecovery
  signAccount: (account: Address, digest: Hex) => Promise<Hex>
  target: Address
  chainId: number
  chainNow: () => Promise<bigint>
  channel: SwapEscrowExitChannel
  store: Pick<Withdrawals, "apply">
}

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
