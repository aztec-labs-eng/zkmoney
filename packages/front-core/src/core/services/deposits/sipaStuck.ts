import type { SipaDeposit } from "../../../engine/deposits/sipaDeposits"

export const STUCK_SWEEP_MS = 4 * 60_000

export function isStuckSweep(
  record: Pick<SipaDeposit, "phase" | "startTime" | "sweepTxHash" | "republishAskedAt">,
  now: number,
): boolean {
  return (
    (record.phase === "sweeping" || record.phase === "broadcast") &&
    !record.sweepTxHash &&
    now - (record.republishAskedAt ?? record.startTime) >= STUCK_SWEEP_MS
  )
}
