import type { SIPADepositRecord } from "./SIPADepositStore"

/** How long a `sweeping` record has to sit before it offers recovery. Counted by `stuckSweepAt`. */
export const STUCK_SWEEP_MS = 10 * 60_000

/**
 * When `record`'s sweep turns stuck: `STUCK_SWEEP_MS` after this wallet first saw its funds, so a deposit found late
 * is not stuck on sight. A record with no `seenAt` counts from `startTime`.
 */
export function stuckSweepAt(record: Pick<SIPADepositRecord, "startTime" | "seenAt">): number {
  return (record.seenAt ?? record.startTime) + STUCK_SWEEP_MS
}

/**
 * A `sweeping` or `broadcast` record nothing has moved by `stuckSweepAt` — the state the exits
 * are offered from. A `broadcast` record this old means no relayer ever acknowledged the deposit
 * (e.g. it was funded on a since-retired deployment); the funding read in each exit still gates an
 * unfunded one. `sweepTxHash` here is a confirmed self-sweep: the funds are already in the portal
 * and the next sync scan advances the record, so it is waiting, not stuck.
 */
export function isStuckSweep(
  record: Pick<SIPADepositRecord, "phase" | "startTime" | "seenAt" | "sweepTxHash">,
  now: number = Date.now(),
): boolean {
  return (
    (record.phase === "sweeping" || record.phase === "broadcast") &&
    !record.sweepTxHash &&
    now >= stuckSweepAt(record)
  )
}
