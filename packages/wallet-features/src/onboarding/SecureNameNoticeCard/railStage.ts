// hermes-check: skipped until S9 -- ZKM-2271
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  canManualRegistrationSweep,
  fundsIn,
  isStuckSweep,
  selectSipaDeposit,
  sipaReasonShown,
  type PendingRegistrationRecord,
  type RecordSet,
  type RegistrationStage,
  type SipaDeposit,
  type SipaProcessingState,
} from "@obsidion/front-core/headless"

/**
 * The open registration's deposit on the rail at `now`, and why its sweep waits when the bell says
 * so. A stated reason or a stuck sweep has no known end (`openEnded`).
 */
export function railStage(
  record: PendingRegistrationRecord | null,
  deposits: RecordSet<SipaDeposit>,
  stateFor: (sipaAddress: string) => SipaProcessingState | undefined,
  now: number,
) {
  const deposit = record ? selectSipaDeposit(deposits, record.sipaAddress) ?? null : null
  const processing = deposit ? stateFor(deposit.sipaAddress) : undefined
  const shown = deposit && sipaReasonShown(processing, deposit, now) ? processing : undefined
  const stuck = deposit !== null && isStuckSweep(deposit, now)
  return { deposit, shown, openEnded: shown !== undefined || stuck }
}

export type RailStage = ReturnType<typeof railStage>

/**
 * Whether only the user's manual sweep can finish the record: the address it replaced spent the
 * account's one-shot broadcast, so no relayer ever learns this one.
 */
export function registrationSweepManualOnly(
  record: Pick<
    PendingRegistrationRecord,
    "phase" | "sweptAt" | "sweepTxHash" | "retiredAt" | "replaced"
  >,
): boolean {
  return record.replaced?.broadcastSpent === true && canManualRegistrationSweep(record)
}

/**
 * The notice Home's card shows ahead of its usual stages: an address a redeploy retired, which
 * nothing registers whatever it holds, or a deposit in at an address only a manual sweep registers.
 */
export function cardNotice(
  record: PendingRegistrationRecord,
  stage: RegistrationStage,
  deposits: RecordSet<SipaDeposit>,
): "retired" | "manualSweep" | null {
  if (record.retiredAt !== undefined) return "retired"
  const arrived = fundsIn(stage) || stage === "funding"
  if (
    arrived &&
    registrationSweepManualOnly(record) &&
    selectSipaDeposit(deposits, record.sipaAddress)
  )
    return "manualSweep"
  return null
}
