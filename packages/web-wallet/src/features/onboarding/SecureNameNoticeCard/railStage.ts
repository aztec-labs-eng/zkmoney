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

/** The open registration's deposit on the rail, and why its sweep waits when the bell says so. */
export interface RailStage {
  deposit: SipaDeposit | null
  shown: SipaProcessingState | undefined
}

export function railStage(
  record: PendingRegistrationRecord | null,
  deposits: RecordSet<SipaDeposit>,
  stateFor: (sipaAddress: string) => SipaProcessingState | undefined,
): RailStage {
  const deposit = record ? selectSipaDeposit(deposits, record.sipaAddress) : undefined
  if (!deposit) return { deposit: null, shown: undefined }
  const processing = stateFor(deposit.sipaAddress)
  return { deposit, shown: sipaReasonShown(processing, deposit) ? processing : undefined }
}

/** A stated reason or a stuck sweep has no known end, so the hero promises no short wait. */
export function railWaitOpenEnded({ deposit, shown }: RailStage): boolean {
  return shown !== undefined || (deposit !== null && isStuckSweep(deposit))
}

/** When the open deposit's sweep turns stuck, if that is still ahead. */
export function railStuckAt({ deposit }: RailStage): number | null {
  if (!deposit || isStuckSweep(deposit)) return null
  return deposit.phase === "sweeping" || deposit.phase === "broadcast"
    ? deposit.startTime + STUCK_SWEEP_MS
    : null
}
