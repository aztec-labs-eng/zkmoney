/** Where a run stands, as the Upgrading page draws it (Figma 389:31309). */
import type { MetadataMigrationPhase, MetadataMigrationRecord } from "@obsidion/front-core"
import { upgradingCopy } from "./cutoverCopy"

export interface UpgradeRing {
  percent: number
  caption: string
}

/** The ring's figure and caption for a run's phase; before the sends, its share of approvals. */
export function upgradeProgress(
  phase: MetadataMigrationPhase | undefined,
  approvals?: { approved: number; total: number },
): UpgradeRing {
  switch (phase) {
    case undefined:
    case "preparing":
    case "needsApproval":
    case "needsAttention": {
      const share = approvals?.total ? approvals.approved / approvals.total : 0
      return { percent: 1 + Math.round(30 * share), caption: upgradingCopy.withdrawing }
    }
    case "broadcasting":
      return { percent: 33, caption: upgradingCopy.withdrawing }
    case "awaitingMessages":
      return { percent: 38, caption: upgradingCopy.left(3) }
    case "waiting":
      return { percent: 50, caption: upgradingCopy.left(3) }
    case "subscribing":
      return { percent: 60, caption: upgradingCopy.left(2) }
    case "recovering":
      return { percent: 70, caption: upgradingCopy.left(2) }
    case "arriving":
      return { percent: 85, caption: upgradingCopy.left(2) }
    default:
      return { percent: 100, caption: upgradingCopy.left(0) }
  }
}

/**
 * An upgrade's ring over all its runs: their share of the upgrade's `approvals` until each has approved,
 * then the mean of their figures, captioned by the run furthest behind. The queue runs one source at a
 * time, so one run's phase alone jumps back as the next starts.
 */
export function queueProgress(
  runs: readonly (Pick<MetadataMigrationRecord, "phase" | "approvals"> | null)[],
  approvals?: { approved: number; total: number },
): UpgradeRing {
  if (runs.some((run) => !run || run.phase === "preparing" || run.phase === "needsApproval"))
    return upgradeProgress(undefined, approvals)
  const rings = runs.map((run) => upgradeProgress(run!.phase, run!.approvals))
  const behind = rings.reduce((a, b) => (b.percent < a.percent ? b : a))
  const mean = rings.reduce((sum, ring) => sum + ring.percent, 0) / rings.length
  return { percent: Math.round(mean), caption: behind.caption }
}
