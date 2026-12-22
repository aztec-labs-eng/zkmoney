import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { Address, Hex } from "viem"
import { escrowERC20RecoveryDigest } from "@obsidion/l1-contracts/escrow.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  loggedBefore,
  type SwapEscrowReader,
  type SwapEscrowRecovery,
  type SwapRecovery,
  type WithdrawalFinalizationReader,
} from "@obsidion/sdk"
import { logger } from "../utils/logger"
import { WalletError } from "../engine/errors"

import {
  escrowHeldToken,
  escrowLeg,
  escrowRecoverCall,
  escrowRelease,
  escrowRunCall,
  isBridgeRefund,
  type EscrowLeg,
} from "../core/services/bridge/escrowLeg"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import type { Withdrawals } from "../engine/withdrawals/withdrawals"

export const SWAP_ESCROW_RECOVERY_DEADLINE_S = 60n * 60n

export interface SwapEscrowExitChannel {
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  waitForReceipt: (hash: Hex) => Promise<boolean>
}

export interface SwapEscrowExitDeps {
  record: WithdrawalRecord
  channel: SwapEscrowExitChannel
  reader: Pick<SwapEscrowReader, "tokenBalance" | "isDeployed" | "executedLog" | "logsIn">
  finalization?: Pick<WithdrawalFinalizationReader, "releaseIn">
  store: Pick<Withdrawals, "apply">
}

export interface SwapEscrowRecoveryDeps extends SwapEscrowExitDeps {
  recovery: SwapRecovery
  signAccount: (account: Address, digest: Hex) => Promise<Hex>
  target: Address
  dai: Address
  chainId: number
  makeNonce?: () => Uint8Array
  chainNow: () => Promise<bigint>
}

function requireLeg(record: WithdrawalRecord) {
  const leg = escrowLeg(record)
  if (!leg) throw new WalletError("withdraw.escrowUnstored", recordKey(record))
  return leg
}

export async function requireFunded(
  deps: { reader: Pick<SwapEscrowReader, "tokenBalance"> },
  escrow: Address,
  token: Address,
  ran = "This swap has already completed. The record will update shortly.",
  floor = 0n,
): Promise<void> {
  if ((await deps.reader.tokenBalance(token, escrow)) <= floor)
    throw new WalletError("withdraw.escrowRan", ran)
}

async function releasedRun(
  deps: Pick<SwapEscrowExitDeps, "reader" | "finalization">,
  leg: EscrowLeg,
  record: WithdrawalRecord,
) {
  const { l1TxHash, withdrawalId } = record
  const release =
    escrowRelease(record) ??
    (l1TxHash && withdrawalId
      ? await deps.finalization?.releaseIn?.(l1TxHash, withdrawalId)
      : undefined)
  return deps.reader.executedLog(leg.factory, leg.escrow, release)
}

async function requireUnrun(
  deps: Pick<SwapEscrowExitDeps, "reader" | "finalization">,
  leg: EscrowLeg,
  record: WithdrawalRecord,
): Promise<void> {
  if (await releasedRun(deps, leg, record))
    throw new WalletError("withdraw.escrowRan", recordKey(record))
}

function recordKey(record: WithdrawalRecord): string {
  return record.l2TxHash ?? record.localId
}

export async function runSwapEscrowExecute(
  deps: SwapEscrowExitDeps & { dai: Address },
): Promise<Hex> {
  const { record } = deps
  const leg = requireLeg(record)
  await requireFunded(deps, leg.escrow, deps.dai, undefined, leg.relayerTip)
  await requireUnrun(deps, leg, record)
  const call = escrowRunCall(leg)

  logger.log(`[swapEscrow] executing ${leg.escrow.slice(0, 10)}… (awaiting wallet signature)`)
  const hash = await deps.channel.sendTransaction(call.to, call.data)
  logger.log(`[swapEscrow] execute tx ${hash} sent — awaiting receipt`)
  if (!(await deps.channel.waitForReceipt(hash))) {
    throw new WalletError("tx.failed", `swap transaction ${hash} reverted`)
  }
  const { executed } = await deps.reader.logsIn(hash, leg.factory, leg.escrow)
  const first = executed && (await releasedRun(deps, leg, record))
  if (!executed || (first && first.txHash.toLowerCase() !== executed.txHash.toLowerCase()))
    throw new WalletError("withdraw.escrowRan", recordKey(record))
  await deps.store.apply(recordKey(record), {
    type: "patch",
    fields: {
      phase: leg.kind === "bridge" ? "bridging" : "done",
      swapExecuteTxHash: hash,
      reorgEpoch: record.reorgEpoch,
    },
  })
  logger.log(`[swapEscrow] executed ${leg.escrow.slice(0, 10)}… in tx ${hash}`)
  return hash
}

export type EscrowRecoverySigning = Omit<SwapEscrowRecoveryDeps, "record" | "store">

export async function signEscrowRecovery(
  deps: Omit<EscrowRecoverySigning, "channel" | "dai" | "reader"> & {
    reader: Pick<SwapEscrowReader, "tokenBalance">
  },
  escrow: Address,
  recoveryCommitment: Hex,
  token: Address,
  copy: { owner: string; ran?: string } = { owner: "withdrawal" },
): Promise<{ signature: Hex; nonce: Hex; deadline: bigint }> {
  const { recovery } = deps
  const commitment = deriveRecoveryCommitment(
    recovery.salt,
    EthAddress.fromString(recovery.account),
  )
  if (commitment.toString().toLowerCase() !== recoveryCommitment.toLowerCase()) {
    throw new WalletError("escrow.recoveryAccountMismatch", escrow, {
      data: { owner: copy.owner },
    })
  }
  await requireFunded(deps, escrow, token, copy.ran)
  const nonceBytes = deps.makeNonce?.() ?? crypto.getRandomValues(new Uint8Array(32))
  const nonce = `0x${Buffer.from(nonceBytes).toString("hex")}` as Hex
  const deadline = (await deps.chainNow()) + SWAP_ESCROW_RECOVERY_DEADLINE_S
  const digest = escrowERC20RecoveryDigest(
    escrow,
    BigInt(deps.chainId),
    deps.target,
    token,
    nonce,
    deadline,
  )
  return { signature: await deps.signAccount(recovery.account, digest), nonce, deadline }
}

export async function runSwapEscrowRecovery(
  deps: SwapEscrowRecoveryDeps,
): Promise<SwapEscrowRecovery> {
  const { record, recovery } = deps
  const leg = requireLeg(record)
  const token = escrowHeldToken(leg, record, deps.dai)
  const refund = isBridgeRefund(record)
  if (!refund) await requireUnrun(deps, leg, record)
  const signed = await signEscrowRecovery(deps, leg.escrow, leg.recoveryCommitment, token)
  const call = escrowRecoverCall(leg, {
    deployed: await deps.reader.isDeployed(leg.escrow),
    recovery,
    target: deps.target,
    token,
    ...signed,
  })

  logger.log(
    `[swapEscrow] recovering ${leg.escrow.slice(0, 10)}… → ${deps.target.slice(
      0,
      10,
    )}… (awaiting wallet signature)`,
  )
  const hash = await deps.channel.sendTransaction(call.to, call.data)
  logger.log(`[swapEscrow] recovery tx ${hash} sent — awaiting receipt`)
  if (!(await deps.channel.waitForReceipt(hash))) {
    throw new WalletError("tx.failed", `recovery transaction ${hash} reverted`)
  }
  const { recovered } = await deps.reader.logsIn(hash, leg.factory, leg.escrow)
  if (!recovered)
    throw new WalletError("invariant", `recovery transaction ${hash} logged no recovery`)
  const ran = refund ? undefined : await releasedRun(deps, leg, record)
  if (!ran || loggedBefore(recovered, ran)) {
    await deps.store.apply(recordKey(record), {
      type: "patch",
      fields: {
        phase: "recovered",
        recoveryTxHash: hash,
        recoveryTarget: deps.target,
        reorgEpoch: record.reorgEpoch,
      },
    })
  }
  logger.log(`[swapEscrow] recovered ${leg.escrow.slice(0, 10)}… in tx ${hash}`)
  return recovered
}
