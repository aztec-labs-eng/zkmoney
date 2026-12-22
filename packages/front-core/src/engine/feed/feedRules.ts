import { formatUnits, type Hex } from "viem"
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  REGISTRATION_SCHEDULE_DEFAULTS,
} from "@obsidion/core/constants"
import type { UpgradeBatchItem } from "../../core/migration/upgradeActivity"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import { withdrawalAmounts } from "../../core/services/bridge/withdrawalAmounts"
import {
  canExitExecutorWithdrawal,
  canRecoverStablecoinPayout,
  canRecoverSwap,
  canSelfExecuteSwap,
  canSelfFinalizeWithdrawal,
  SWAP_STUCK_THRESHOLD_MS,
} from "../../core/services/bridge/withdrawalPhases"
import {
  isAwaitingSweep,
  sipaSweepAllowed,
  type SipaProcessingState,
} from "../../core/services/deposits/sipaProcessing"
import { isStuckSweep } from "../../core/services/deposits/sipaStuck"
import {
  isAccountMoveSipa,
  isSettledSipaPhase,
  isUnfundedSipaDeposit,
  type SIPADepositPhase,
  type SipaDeposit,
} from "../deposits/sipaDeposits"
import { sipaPaymentIndex } from "../../core/services/deposits/sipaCredits"
import type { OperationIndex } from "../operations/operations"
import type { PendingRegistrationRecord } from "../registration/registrationRecord"
import { recoveryState, type RecoveryState } from "../../core/rotation/backupRotationFlow"
import type { BackupFundingSplit } from "../backup/backupAddQuote"
import type {
  BackupRotationPhase,
  BackupRotationPlan,
  BackupRotationRecord,
} from "../backup/backupRotations"
import type { MoveState } from "../moves/moveState"
import type { MoveRecord } from "../moves/moveTransition"
import type { TokenTransaction, Transaction } from "../../types/transactions"

export function isMoveFromPrevious(
  tx: Transaction,
  previousAccount?: string,
  account?: string,
): boolean {
  if (!previousAccount) return false
  const { senderL2Address, recipientL2Address } = tx as TokenTransaction
  if (senderL2Address?.toLowerCase() !== previousAccount.toLowerCase()) return false
  if (tx.action === "receive") return true
  return (
    tx.action === "send" && !!account && recipientL2Address?.toLowerCase() === account.toLowerCase()
  )
}

export function isReceiveAtPrevious(tx: Transaction, previousAccount?: string): boolean {
  if (!previousAccount || tx.action !== "receive") return false
  const { recipientL2Address } = tx as TokenTransaction
  return recipientL2Address?.toLowerCase() === previousAccount.toLowerCase()
}

export function isDepositToPrevious(
  record: Pick<SipaDeposit, "recipientL2Address">,
  previousAccount?: string,
): boolean {
  return (
    !!previousAccount && record.recipientL2Address?.toLowerCase() === previousAccount.toLowerCase()
  )
}

export function isWaitingAtPrevious(
  record: SipaDeposit,
  previousAccount: string | undefined,
  offer: DepositOffer | null,
): boolean {
  return (
    isDepositToPrevious(record, previousAccount) &&
    !isSettledSipaPhase(record.phase) &&
    record.phase !== "recoverable" &&
    !offer
  )
}

export type BridgeActivityItem =
  | {
      kind: "bridge.sipaDeposit"
      record: SipaDeposit
      processing?: SipaProcessingState
      payment?: string
    }
  | { kind: "bridge.withdrawal"; record: WithdrawalRecord }

export type UpgradeActivityItem = { kind: "upgrade.batch"; batch: UpgradeBatchItem }

export type ActivityItem = BridgeActivityItem | UpgradeActivityItem

export function itemStartTime(item: ActivityItem): number {
  return "record" in item ? item.record.startTime : item.batch.startTime
}

export function hiddenBehindOwnWithdrawal(
  record: SipaDeposit,
  withdrawals: readonly WithdrawalRecord[],
  now: number,
): boolean {
  const surfaces = record.phase === "failed" || record.phase === "recoverable"
  if (surfaces && !isStoppedBackupDeposit(record)) return false
  if (isStuckSweep(record, now) && !isAccountMoveSipa(record)) return false
  const sipa = record.sipaAddress.toLowerCase()
  const funding = withdrawals.filter(
    (w) => w.recipient.toLowerCase() === sipa && w.intent !== "migration",
  )
  return funding.length > 0 && funding.some((w) => w.phase !== "failed")
}

export function neverCreditsL2(phase: SIPADepositPhase): boolean {
  return phase === "recoverable" || phase === "recovered"
}

export type RecoveryReason = "unsweepable" | "stuck" | "registration-quote" | "stranded"

export function recoveryReasonFor(
  record: Pick<
    SipaDeposit,
    "phase" | "messageSecret" | "startTime" | "sweepTxHash" | "republishAskedAt"
  >,
  now: number,
): RecoveryReason | null {
  if (!record.messageSecret) return null
  if (record.phase === "recoverable") return "unsweepable"
  return isStuckSweep(record, now) ? "stuck" : null
}

export function canSelfSweep(
  record: Pick<
    SipaDeposit,
    | "phase"
    | "startTime"
    | "sweepTxHash"
    | "republishAskedAt"
    | "recipientHash"
    | "recoveryAddress"
    | "origin"
  >,
  now: number,
): boolean {
  return (
    isStuckSweep(record, now) &&
    !!record.recipientHash &&
    !!(record.recoveryAddress || record.origin)
  )
}

export type RegistrationRef = Pick<
  PendingRegistrationRecord,
  "sipaAddress" | "tag" | "phase" | "sweptAt" | "sweepTxHash" | "fundedAt" | "retiredAt"
>

export interface Registrations {
  records: readonly RegistrationRef[]
  handle?: string
}

export function canManualRegistrationSweep(
  record: Pick<PendingRegistrationRecord, "phase" | "sweptAt" | "sweepTxHash" | "retiredAt">,
): boolean {
  return (
    (record.phase === "awaiting_deposit" || record.phase === "funded") &&
    record.sweptAt === undefined &&
    record.sweepTxHash === undefined &&
    record.retiredAt === undefined
  )
}

export function registrationFor(
  registrations: Registrations,
  sipaAddress: string,
): RegistrationRef | undefined {
  const needle = sipaAddress.toLowerCase()
  return registrations.records.find((r) => r.sipaAddress.toLowerCase() === needle)
}

export function registrationTagForSipa(
  registrations: Registrations,
  sipaAddress: string,
  deposit?: Pick<SipaDeposit, "intent">,
): string | undefined {
  const pending = registrationFor(registrations, sipaAddress)
  if (pending) return pending.tag
  return deposit?.intent === "registration" ? registrations.handle : undefined
}

export function registrationTagForDeposit(
  registrations: Registrations,
  deposit: Pick<SipaDeposit, "sipaAddress" | "intent" | "phase">,
): string | undefined {
  const pending = registrationFor(registrations, deposit.sipaAddress)
  const refunded =
    !!pending &&
    deposit.phase === "recovered" &&
    pending.phase === "awaiting_deposit" &&
    pending.fundedAt === undefined
  return refunded ? undefined : registrationTagForSipa(registrations, deposit.sipaAddress, deposit)
}

export interface DepositOffer {
  reason: RecoveryReason | null
  canSweep: boolean
  sweepable: boolean
  waiting: boolean
  action: "sweep" | "recover"
}

export interface DepositContext {
  processing?: SipaProcessingState
  registration?: RegistrationRef
  now: number
}

export function depositExitOffer(
  record: SipaDeposit,
  { processing, registration, now }: DepositContext,
): DepositOffer | null {
  if (isUnfundedSipaDeposit(record) || isAccountMoveSipa(record)) return null
  const retired =
    registration?.retiredAt !== undefined && !!record.messageSecret && isAwaitingSweep(record)
  const reason = retired ? "unsweepable" : recoveryReasonFor(record, now)
  const sweepable = registration
    ? isStuckSweep(record, now) && canManualRegistrationSweep(registration)
    : canSelfSweep(record, now)
  const canSweep = sweepable && sipaSweepAllowed(processing)
  if (!reason && !canSweep) return null
  const waiting = reason === "stuck" || sweepable
  return { reason, canSweep, sweepable, waiting, action: canSweep ? "sweep" : "recover" }
}

export function depositDetailOffer(
  record: SipaDeposit,
  context: DepositContext,
): DepositOffer | null {
  const clocked = depositExitOffer(record, context)
  if (clocked) return clocked
  if (!isAwaitingSweep(record) || isAccountMoveSipa(record)) return null
  if (!record.recipientHash || (!record.recoveryAddress && !record.origin)) return null
  if (context.registration && !canManualRegistrationSweep(context.registration)) return null
  if (!sipaSweepAllowed(context.processing)) return null
  return { reason: null, canSweep: true, sweepable: true, waiting: true, action: "sweep" }
}

export type SwapExitReason = "unswappable" | "stuck"

export function swapExitReasonFor(record: WithdrawalRecord, now: number): SwapExitReason | null {
  if (canRecoverSwap(record) || canRecoverStablecoinPayout(record, now)) return "unswappable"
  return canSelfExecuteSwap(record, now) || canExitExecutorWithdrawal(record, now) ? "stuck" : null
}

export type WithdrawalExit = { kind: "finalize" } | { kind: "swap"; reason: SwapExitReason }

export function withdrawalExit(record: WithdrawalRecord, now: number): WithdrawalExit | undefined {
  if (canSelfFinalizeWithdrawal(record, now)) return { kind: "finalize" }
  const reason = swapExitReasonFor(record, now)
  return reason ? { kind: "swap", reason } : undefined
}

const BEFORE_SWEEP: readonly BackupRotationPhase[] = ["created", "signed", "published", "funded"]

const PAST_ACCOUNT_CHANGE: readonly BackupRotationPhase[] = [
  "swept",
  "installed",
  "rerooted",
  "moved",
  "done",
]

export interface FundingRecovery {
  state: RecoveryState | "unread"
  deposited?: string
  recoveryTxHash?: Hex
}

const swept = (deposit: SipaDeposit) =>
  !!deposit.sweepTxHash || !!deposit.inboxIndex || !!deposit.claimedInboxIndexes?.length

export const isStoppedBackupDeposit = (deposit: SipaDeposit) =>
  isAccountMoveSipa(deposit) &&
  !swept(deposit) &&
  (neverCreditsL2(deposit.phase) || deposit.phase === "failed")

export const isAddedBackupDeposit = (deposit: SipaDeposit) =>
  isAccountMoveSipa(deposit) && swept(deposit)

const attemptOf = (
  record: WithdrawalRecord,
  rotations: readonly BackupRotationRecord[] | "unread",
) =>
  rotations === "unread"
    ? undefined
    : rotations.find((r) => r.fundings.some((f) => f.localId === record.localId))

export function backupAdded(
  record: WithdrawalRecord,
  rotations: readonly BackupRotationRecord[] | "unread",
  deposit: SipaDeposit | undefined,
): boolean {
  if (withdrawalIntent(record, deposit) !== "backup" || record.phase !== "done") return false
  if (rotations === "unread") return false
  const rotation = attemptOf(record, rotations)
  if (!rotation) return !!deposit && swept(deposit)
  const phase = rotation.phase === "attention" ? rotation.suspended : rotation.phase
  return phase === "done"
}

export function fundingRecovery(
  record: WithdrawalRecord,
  rotations: readonly BackupRotationRecord[] | "unread",
  deposit: SipaDeposit | undefined,
  ops: OperationIndex,
): FundingRecovery | undefined {
  if (withdrawalIntent(record, deposit) !== "backup" || record.phase !== "done") return undefined
  const rotation = attemptOf(record, rotations)
  if (rotation) {
    const { suspended, plan, recovery, recovered } = rotation
    if (suspended && PAST_ACCOUNT_CHANGE.includes(suspended)) return undefined
    if (suspended === "recovered") {
      return {
        state: "recovered",
        deposited: plan?.deposited,
        ...(recovered ? { recoveryTxHash: recovered.txHash } : {}),
      }
    }
    const state = recoveryState(rotation, ops)
    if (!state) return undefined
    const tx = state === "recovered" ? recovered ?? recovery : recovery
    return {
      state,
      ...(state === "recovered" && plan?.deposited ? { deposited: plan.deposited } : {}),
      ...(tx ? { recoveryTxHash: tx.txHash } : {}),
    }
  }
  if (deposit && swept(deposit)) return rotations === "unread" ? { state: "unread" } : undefined
  if (deposit?.recoveryTxHash) {
    const final = deposit.phase === "recovered" || rotations !== "unread"
    return { state: final ? "recovered" : "sent", recoveryTxHash: deposit.recoveryTxHash }
  }
  return rotations === "unread" ? { state: "unread" } : undefined
}

export type MigrationFeeFields = Required<
  Pick<WithdrawalRecord, "relayerTip" | "arrivalFee" | "withdrawalFee">
>

export interface MigrationAmounts {
  exitFeeDisplay: string
  arrivalFeeDisplay: string
  netAtomic: bigint
  netDisplay: string
}

export function migrationAmounts(
  record: Pick<WithdrawalRecord, "amount" | "rawAmount" | "proverTip" | "tokenDecimals"> &
    Partial<MigrationFeeFields>,
): MigrationAmounts | undefined {
  if (record.arrivalFee == null) return undefined
  const exit = withdrawalAmounts(record)
  if (!exit.feeKnown) return undefined
  const arrivalFee = BigInt(record.arrivalFee)
  const netAtomic = exit.netAtomic > arrivalFee ? exit.netAtomic - arrivalFee : 0n
  return {
    exitFeeDisplay: exit.feeDisplay,
    arrivalFeeDisplay: formatUnits(arrivalFee, record.tokenDecimals),
    netAtomic,
    netDisplay: formatUnits(netAtomic, record.tokenDecimals),
  }
}

export function withdrawalIntent(
  record: Pick<WithdrawalRecord, "intent">,
  deposit: Pick<SipaDeposit, "intent"> | undefined,
): WithdrawalRecord["intent"] {
  return record.intent ?? (deposit && isAccountMoveSipa(deposit) ? "backup" : undefined)
}

export interface BackupFee {
  amount: bigint
  hold: bigint
  returned: boolean
}

export function backupFee(
  record: WithdrawalRecord,
  rotations: readonly BackupRotationRecord[] | "unread",
  deposit: SipaDeposit | undefined,
  ops: OperationIndex,
): BackupFee | undefined {
  if (withdrawalIntent(record, deposit) !== "backup" || record.phase === "failed") return undefined
  if (fundingRecovery(record, rotations, deposit, ops)) return undefined
  const released = withdrawalAmounts(record)
  const sent = released.grossAtomic
  const sweep =
    record.phase === "done" && deposit && isAccountMoveSipa(deposit)
      ? deposit.sweeps?.[0]
      : undefined
  if (sweep?.fee != null) {
    const returned = BigInt(sweep.netAmount)
    if (!released.feeKnown || returned + BigInt(sweep.fee) !== released.netAtomic) return undefined
    return { amount: sent - returned, hold: returned, returned: true }
  }
  const attempt = attemptOf(record, rotations)
  if (!attempt?.plan) return undefined
  const phase = attempt.phase === "attention" ? attempt.suspended : attempt.phase
  const awaiting = !!phase && BEFORE_SWEEP.includes(phase) && attempt.attention !== "stranded"
  if (!attempt.sweep && !awaiting) return undefined
  const hold = BigInt(attempt.plan.credited)
  return sent > hold ? { amount: sent - hold, hold, returned: false } : undefined
}

export function registrationCost(
  record: WithdrawalRecord,
  deposit: SipaDeposit | undefined,
): bigint | undefined {
  if (record.phase === "failed") return undefined
  if (record.intent !== "registration" && deposit?.intent !== "registration") return undefined
  const released = withdrawalAmounts(record)
  const less = (returned: bigint) =>
    returned <= GOLDEN_TICKET_BRIDGE_REMAINDER
      ? released.grossAtomic
      : released.grossAtomic - returned
  if (deposit && neverCreditsL2(deposit.phase)) return released.grossAtomic
  if (record.returned !== undefined) return less(BigInt(record.returned))
  const sweep = record.phase === "done" ? deposit?.sweeps?.[0] : undefined
  if (sweep?.fee == null || !released.feeKnown) return undefined
  const returned = BigInt(sweep.netAmount)
  if (returned + BigInt(sweep.fee) !== released.netAtomic) return undefined
  return less(returned)
}

export function backupAddRunning(
  record: WithdrawalRecord,
  rotations: readonly BackupRotationRecord[] | "unread",
  deposit: SipaDeposit | undefined,
  ops: OperationIndex,
): boolean {
  if (withdrawalIntent(record, deposit) !== "backup" || record.phase === "failed") return false
  const rotation = attemptOf(record, rotations)
  if (!rotation || fundingRecovery(record, rotations, deposit, ops)) return false
  const phase = rotation.phase === "attention" ? rotation.suspended : rotation.phase
  return phase !== "done" && phase !== "recovered"
}

export interface BackupFundingQuote extends BackupFundingSplit {
  fees: bigint | { withdrawal: bigint; accountChange: bigint }
}

export function backupFundingQuote(
  plan: Pick<BackupRotationPlan, "fundingAmount" | "deposited" | "credited">,
): BackupFundingQuote {
  const sent = BigInt(plan.fundingAmount)
  const credited = BigInt(plan.credited)
  if (plan.deposited === undefined) return { sent, fees: sent - credited, credited }
  const deposited = BigInt(plan.deposited)
  return {
    sent,
    fees: { withdrawal: sent - deposited, accountChange: deposited - credited },
    credited,
  }
}

export function moveExitOffer(
  item: {
    state: MoveState
    move: Pick<MoveRecord, "phase" | "releasedAt" | "rail">
    burn?: WithdrawalRecord
  },
  rail: { recoverable: boolean; runnable: boolean },
  now: number,
): "finalize" | "run" | "recover" | null {
  const { burn } = item
  const recoverable = item.state.kind === "delayed" && item.state.dropped && rail.recoverable
  if (item.move.rail === "executor" && item.state.kind === "delayed" && rail.recoverable)
    return rail.runnable ? "run" : "recover"
  if (burn && canSelfFinalizeWithdrawal(burn, now)) return "finalize"
  const doneAt = burn?.phase === "done" ? burn.endTime ?? burn.startTime : undefined
  const released = burn ? doneAt : item.move.releasedAt
  if (
    item.move.rail !== "executor" &&
    rail.runnable &&
    rail.recoverable &&
    item.move.phase === "burned" &&
    released !== undefined &&
    now - released >= SWAP_STUCK_THRESHOLD_MS
  )
    return "run"
  return recoverable ? "recover" : null
}

export function tagPriceOf(record: { registrationFee?: string }): bigint {
  const fee = BigInt(record.registrationFee ?? 0)
  const sweepFee = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.fee
  return fee > sweepFee ? fee - sweepFee : 0n
}

export function bridgeItemTime(item: BridgeActivityItem): number {
  if (item.kind === "bridge.sipaDeposit") return item.record.startTime
  return item.record.endTime ?? item.record.startTime
}

type DepositBridgeItem = Extract<ActivityItem, { kind: "bridge.sipaDeposit" }>

export const depositRowPayment = (item: { record: SipaDeposit; payment?: string }) =>
  item.payment ?? sipaPaymentIndex(item.record)

export function findBridgeItem(
  items: readonly ActivityItem[],
  target: { openWithdrawalId?: string; openDepositAddress?: string; openTxHash?: string },
): BridgeActivityItem | undefined {
  const { openWithdrawalId, openDepositAddress } = target
  if (openDepositAddress) return depositDetailItem(items, openDepositAddress)
  const txHash = target.openTxHash?.toLowerCase()
  if (!openWithdrawalId && !txHash) return undefined
  return items.find(
    (item): item is BridgeActivityItem =>
      item.kind === "bridge.withdrawal" &&
      (item.record.localId === openWithdrawalId ||
        (!!txHash && item.record.l2TxHash?.toLowerCase() === txHash)),
  )
}

export function depositDetailId(item: { record: SipaDeposit; payment?: string }): string {
  const payment = depositRowPayment(item)
  return payment ? `${item.record.sipaAddress}:${payment}` : item.record.sipaAddress
}

export function depositDetailItem(
  items: readonly ActivityItem[],
  id: string,
): DepositBridgeItem | undefined {
  const [address, payment] = id.toLowerCase().split(":")
  const rows = items.filter(
    (item): item is DepositBridgeItem =>
      item.kind === "bridge.sipaDeposit" && item.record.sipaAddress.toLowerCase() === address,
  )
  return (
    (payment ? rows.find((item) => depositRowPayment(item) === payment) : undefined) ??
    rows.find((item) => !item.payment)
  )
}

export function bridgeDetailTarget(
  hit: BridgeActivityItem,
): { kind: "savings" | "withdrawal"; id: string } | { kind: "deposit"; address: string } {
  if (hit.kind === "bridge.sipaDeposit")
    return { kind: "deposit", address: hit.payment ? depositDetailId(hit) : hit.record.sipaAddress }
  if (hit.record.skyMove || hit.record.vaultMove) return { kind: "savings", id: hit.record.localId }
  return { kind: "withdrawal", id: hit.record.groupId ?? hit.record.localId }
}
