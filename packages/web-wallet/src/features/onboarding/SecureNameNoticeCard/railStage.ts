import {
  isStuckSweep,
  selectSipaDeposit,
  sipaReasonShown,
  STUCK_SWEEP_MS,
  type PendingRegistrationRecord,
  type RecordSet,
  type SipaDeposit,
  type SipaProcessingState,
} from "@obsidion/front-core"

/**
 * The open registration's deposit on the rail, and why its sweep waits when the bell says so. A
 * stated reason or a stuck sweep has no known end (`openEnded`); `stuckAt` is when a sweep under
 * way turns stuck, if that is still ahead.
 */
export function railStage(
  record: PendingRegistrationRecord | null,
  deposits: RecordSet<SipaDeposit>,
  stateFor: (sipaAddress: string) => SipaProcessingState | undefined,
) {
  const deposit = record ? selectSipaDeposit(deposits, record.sipaAddress) ?? null : null
  const processing = deposit ? stateFor(deposit.sipaAddress) : undefined
  const shown = deposit && sipaReasonShown(processing, deposit) ? processing : undefined
  const stuck = deposit !== null && isStuckSweep(deposit)
  const underWay = deposit?.phase === "sweeping" || deposit?.phase === "broadcast"
  return {
    deposit,
    shown,
    openEnded: shown !== undefined || stuck,
    stuckAt: deposit && underWay && !stuck ? deposit.startTime + STUCK_SWEEP_MS : null,
  }
}

export type RailStage = ReturnType<typeof railStage>
