/** Where a run stands, as the Upgrading page draws it (Figma 389:31309). */
import type { MetadataMigrationPhase } from "@obsidion/front-core"
import { upgradingCopy } from "./cutoverCopy"

/** The ring's figure and caption for a run's phase; before the sends, its share of approvals. */
export function upgradeProgress(
  phase: MetadataMigrationPhase | undefined,
  approvals?: { approved: number; total: number },
): { percent: number; caption: string } {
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
