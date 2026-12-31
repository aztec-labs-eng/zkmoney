/**
 * The exit of a bridge-out whose bridge refunded its `RecoveryEscrow`. The burn's recovery account
 * signs the factory's `recover`, which deploys the escrow, empties it and pays `target`. Any
 * account can submit it. The signature carries a short deadline, since it is submitted at once.
 */
import {
  encodeRecoveryEscrowRecover,
  recoveryEscrowDigest,
} from "@obsidion/l1-contracts/recovery_escrow.js"
import type { EscrowRecovery, RecoveryEscrowReader } from "@obsidion/sdk"
import type { Hex } from "viem"
import { refundEscrow } from "../engine/withdrawals/refundEscrow"
import { WalletError } from "../engine/errors"
import { logger } from "../utils/logger"
import {
  opensRecoveryCommitment,
  RECOVERY_DEADLINE_S,
  type ExecutorRecoveryDeps,
} from "./executorRecovery"

export interface RefundRecoveryDeps extends Omit<ExecutorRecoveryDeps, "release"> {
  reader: Pick<RecoveryEscrowReader, "tokenBalance" | "recoveredIn">
}

/** Send a bridge's refund to `target`. Resolves to what the escrow logged. */
export async function runRefundRecovery(deps: RefundRecoveryDeps): Promise<EscrowRecovery> {
  const { record, recovery, reader, channel, target } = deps
  const held = refundEscrow(record)
  if (!held) throw new WalletError("withdraw.detailsUnstored", record.localId)
  const { factory, escrow, token } = held
  // Either refusal spares the user a transaction that reverts.
  if (!opensRecoveryCommitment(recovery, held.recoveryCommitment))
    throw new WalletError("withdraw.recoveryAccountMismatch", record.localId)
  if ((await reader.tokenBalance(token, escrow)) === 0n)
    throw new WalletError("withdraw.refundRecovered", escrow)

  const deadline = (await deps.chainNow()) + RECOVERY_DEADLINE_S
  const chainId = BigInt(deps.chainId)
  const digest = recoveryEscrowDigest({ escrow, chainId, target, token, deadline })
  const { account } = recovery
  const signature = await deps.signAccount(account, digest)
  const recoverySalt = recovery.salt.toString() as Hex
  logger.log(`[refundRecovery] recovering ${escrow.slice(0, 10)}… → ${target.slice(0, 10)}…`)
  const hash = await channel.sendTransaction(
    factory,
    encodeRecoveryEscrowRecover({ recoverySalt, account, signature, target, token, deadline }),
  )
  if (!(await channel.waitForReceipt(hash))) {
    throw new WalletError("tx.failed", `recovery transaction ${hash} reverted`)
  }
  const recovered = await reader.recoveredIn(hash, escrow)
  if (!recovered)
    throw new WalletError("invariant", `recovery transaction ${hash} logged no recovery`)
  await deps.store.apply(record.l2TxHash ?? record.localId, {
    type: "patch",
    fields: {
      phase: "recovered",
      recoveryTxHash: recovered.txHash,
      recoveryTarget: target,
      reorgEpoch: record.reorgEpoch,
    },
  })
  return recovered
}
