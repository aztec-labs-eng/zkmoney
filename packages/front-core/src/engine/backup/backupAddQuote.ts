import { L1_SETTLED_DEPTH } from "@obsidion/core/constants"
import type { FundingAmount } from "@obsidion/sdk"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import type { BackupRotationPhase, BackupRotationRecord } from "./backupRotations"
import { withOperation, type OperationIndex } from "../operations/operations"
import { fundingInFlight, fundingSent, fundingState, moveSendLanded } from "./rotationTransition"

const SETTLE_MS = 15 * 60_000

export const BACKUP_ADD_TAKES_MS = 40 * 60_000

export const BACKUP_ADD_DELAYED_AFTER_MS = 15 * 60_000

export interface BackupAddFees {
  total: bigint
  fixed: bigint
  network: bigint
}

export function backupAddFees(
  funding: Pick<FundingAmount, "amount" | "credited" | "breakdown">,
): BackupAddFees {
  const total = funding.amount - funding.credited
  const network = funding.breakdown.sweepTip
  return { total, fixed: total - network, network }
}

export type BackupAddQuote = BackupAddFees

export function backupAddTakesMs(
  landingSeconds: number,
  epoch: { epochDuration: number; slotDuration: number },
  fullProofSeconds: number,
): number {
  const epochSeconds = epoch.epochDuration * epoch.slotDuration
  return Math.round((landingSeconds + epochSeconds + fullProofSeconds) * 1000) + SETTLE_MS
}

const charged = (record: Pick<BackupRotationRecord, "fundings">, ops: OperationIndex): boolean =>
  fundingInFlight(record, ops) || record.fundings.some((f) => fundingState(f, ops) === "swept")

export const waitsOnGas = (
  record: Pick<BackupRotationRecord, "phase" | "attention" | "suspended" | "fundings">,
  ops: OperationIndex,
): boolean =>
  record.phase === "attention" &&
  record.attention === "route" &&
  (record.suspended === "signed" || record.suspended === "published") &&
  !charged(record, ops)

const WAITING: ReadonlySet<BackupRotationPhase> = new Set(["funded", "swept", "installed"])

export interface BackupAddTiming {
  delayed: boolean
}

export function backupAddTiming(
  record: BackupRotationRecord,
  ops: OperationIndex,
  now: number,
): BackupAddTiming | undefined {
  const parked = record.phase === "attention" && record.attention === "route"
  const phase = parked ? record.suspended : record.phase
  if (!phase || !WAITING.has(phase)) return undefined
  const sent = record.fundings.filter((f) => fundingSent(f, ops)).at(-1)
  if (!sent) return undefined
  const startedAt = withOperation(sent, ops).op?.startedAt
  if (startedAt === undefined) return { delayed: true }
  const expectedAt = startedAt + (record.plan?.takesMs ?? BACKUP_ADD_TAKES_MS)
  return { delayed: parked || now >= expectedAt + BACKUP_ADD_DELAYED_AFTER_MS }
}

export interface BackupAddRelease {
  landingSeconds: number
  landedAt?: number
  standardEtaSeconds: number
  tippedEtaSeconds: number
  l1SlotSeconds: number
}

export interface BackupAddEta {
  seconds: number
  remaining: boolean
}

export type BackupFundingRow = Pick<
  WithdrawalRecord,
  "phase" | "startTime" | "minedAt" | "phaseEnteredAt" | "endTime" | "proverTip"
>

const RELAYER_PICKUP_SLOTS = 2

const sweepSeconds = (l1SlotSeconds: number) =>
  (RELAYER_PICKUP_SLOTS + Number(L1_SETTLED_DEPTH)) * l1SlotSeconds

export function backupAddEta(
  record: Pick<BackupRotationRecord, "phase" | "attention" | "suspended"> | undefined,
  funding: BackupFundingRow | undefined,
  release: BackupAddRelease,
  nowMs: number,
  speed: { tipped: boolean },
): BackupAddEta | undefined {
  const parked = record?.phase === "attention" && record.attention === "route"
  const phase = parked ? record.suspended : record?.phase
  if (phase === "swept" || phase === "installed") return { seconds: 0, remaining: true }
  const tipped = funding ? BigInt(funding.proverTip ?? 0) > 0n : speed.tipped
  const eta = tipped ? release.tippedEtaSeconds : release.standardEtaSeconds
  const tail = RELAYER_PICKUP_SLOTS * release.l1SlotSeconds + sweepSeconds(release.l1SlotSeconds)
  const now = nowMs / 1000
  const left = (atMs: number, seconds: number): BackupAddEta => ({
    seconds: Math.max(0, atMs / 1000 + seconds - now),
    remaining: true,
  })
  switch (funding?.phase) {
    case undefined:
    case "submitting":
      return { seconds: release.landingSeconds + eta + tail, remaining: false }
    case "l2_mined":
    case "awaiting_proven": {
      const landedAt = release.landedAt === undefined ? undefined : release.landedAt * 1000
      return left(landedAt ?? funding.minedAt ?? funding.startTime, eta + tail)
    }
    case "finalizing_l1":
      return left(funding.phaseEnteredAt ?? nowMs, tail)
    case "done":
      return left(funding.endTime ?? nowMs, sweepSeconds(release.l1SlotSeconds))
    default:
      return undefined
  }
}

export interface BackupFundingSplit {
  sent: bigint
  credited: bigint
}

export function backupAddCharged(
  record: Pick<BackupRotationRecord, "plan" | "fundings">,
  ops: OperationIndex,
): BackupFundingSplit | undefined {
  const { plan } = record
  if (!plan || !charged(record, ops)) return undefined
  return { sent: BigInt(plan.fundingAmount), credited: BigInt(plan.credited) }
}

export function backupAddMoved(
  record: Pick<BackupRotationRecord, "move">,
): ReadonlyMap<string, bigint> {
  const moved = new Map<string, bigint>()
  for (const run of record.move?.runs ?? []) {
    for (const chunk of run.chunks) {
      if (!moveSendLanded(chunk)) continue
      moved.set(chunk.token, (moved.get(chunk.token) ?? 0n) + BigInt(chunk.amount))
    }
  }
  return moved
}
