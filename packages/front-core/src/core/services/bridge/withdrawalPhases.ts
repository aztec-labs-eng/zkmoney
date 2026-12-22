import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Hex } from "viem"
import { escrowLeg } from "./escrowLeg"
import type { WithdrawalPhase, WithdrawalRecord } from "./types"

export const WITHDRAWAL_DELAYED_THRESHOLD_MS = 60 * 60 * 1000

export const SWAP_STUCK_THRESHOLD_MS = 5 * 60 * 1000

const POST_MINE_NONTERMINAL_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "swapping",
])

export function isTerminalPhase(phase: WithdrawalPhase): boolean {
  return phase === "done" || phase === "recovered" || phase === "failed"
}

export function isPostMineNonTerminal(phase: WithdrawalPhase): boolean {
  return POST_MINE_NONTERMINAL_PHASES.has(phase)
}

export function isAtLeastProven(status: TxStatus): boolean {
  return status === TxStatus.PROVEN || status === TxStatus.FINALIZED
}

export function droppedMayLand(
  record: Pick<WithdrawalRecord, "skyMove" | "vaultMove" | "expiresAtMs" | "startTime">,
  receipt: { status: TxStatus },
  now: number,
): boolean {
  if (receipt.status !== TxStatus.DROPPED || (!record.skyMove && !record.vaultMove)) return false
  const expiresAtMs = record.expiresAtMs ?? record.startTime + MAX_TX_LIFETIME_MS
  return now <= expiresAtMs + CLOCK_SKEW_MARGIN_MS
}

export function waitingSince(
  record: Pick<WithdrawalRecord, "phaseEnteredAt" | "startTime" | "rebuilt" | "reorgEpoch">,
): number {
  if (record.rebuilt && !record.reorgEpoch) return record.startTime
  return record.phaseEnteredAt ?? record.startTime
}

export function isWithdrawalDelayed(
  record: WithdrawalRecord,
  now: number,
  thresholdMs: number = WITHDRAWAL_DELAYED_THRESHOLD_MS,
): boolean {
  if (!isPostMineNonTerminal(record.phase)) return false
  return now - waitingSince(record) >= thresholdMs
}

export function isEscrowBurn(record: Pick<WithdrawalRecord, "source" | "intent">): boolean {
  return record.source === "paylink" && record.intent !== "registration"
}

export function canBuildRelease(
  record: Pick<WithdrawalRecord, "source" | "intent" | "finalizationRequest">,
): boolean {
  return !isEscrowBurn(record) || record.finalizationRequest !== undefined
}

export function canSelfFinalizeWithdrawal(record: WithdrawalRecord, now: number): boolean {
  return (
    !record.stablecoinPayout &&
    !executorRecoveryNonce(record) &&
    canBuildRelease(record) &&
    record.phase === "finalizing_l1" &&
    isWithdrawalDelayed(record, now) &&
    !!record.l2TxHash &&
    !record.finalizeTxHash
  )
}

export function canSelfExecuteSwap(
  record: WithdrawalRecord,
  now: number,
  thresholdMs: number = SWAP_STUCK_THRESHOLD_MS,
): boolean {
  return (
    record.phase === "swapping" &&
    escrowLeg(record) !== undefined &&
    !record.swapExecuteTxHash &&
    isWithdrawalDelayed(record, now, thresholdMs)
  )
}

export function canRecoverSwap(record: WithdrawalRecord): boolean {
  return record.phase === "recoverable" && escrowLeg(record) !== undefined
}

export function canRecoverStablecoinPayout(record: WithdrawalRecord, now: number): boolean {
  return (
    record.stablecoinPayout !== undefined &&
    canBuildRelease(record) &&
    record.phase === "finalizing_l1" &&
    !!record.l2TxHash &&
    !record.recoveryTxHash &&
    isWithdrawalDelayed(record, now)
  )
}

export function executorRecoveryNonce(
  record: Pick<WithdrawalRecord, "bridgeOut" | "executorSwap">,
): Hex | undefined {
  const leg = record.bridgeOut?.executor ? record.bridgeOut : record.executorSwap
  return leg?.executor ? leg.nonce : undefined
}

export function canExitExecutorWithdrawal(record: WithdrawalRecord, now: number): boolean {
  return (
    executorRecoveryNonce(record) !== undefined &&
    canBuildRelease(record) &&
    record.phase === "finalizing_l1" &&
    !!record.l2TxHash &&
    !record.finalizeTxHash &&
    !record.recoveryTxHash &&
    isWithdrawalDelayed(record, now)
  )
}
