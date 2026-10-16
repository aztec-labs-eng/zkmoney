import type { MetadataMigrationPhase, MetadataMigrationRecord } from "@obsidion/front-core"

/** Where a run stands, as the upgrade dialog says it. */
export const upgradePhaseLabel: Record<MetadataMigrationPhase, string> = {
  preparing: "Preparing your upgrade",
  broadcasting: "Sending your upgrade",
  funding: "Waiting for funds to upgrade",
  awaitingMessages: "Waiting for your first transfer to arrive",
  subscribing: "Setting up your account on the new version",
  recovering: "Sending your remaining funds",
  arriving: "Your funds are on their way",
  done: "Upgrade complete",
  needsAttention: "Your upgrade needs attention",
  needsApproval: "Your upgrade needs your approval",
}

/** What stopped a run, in the user's terms; the cause itself goes to the console. */
export function upgradeStopText(record: MetadataMigrationRecord): string {
  if (record.phase === "needsApproval")
    return "More funds reached your old version. Approve moving them to finish."
  if (record.stale)
    return "Your old version changed since this upgrade was prepared. Continue to prepare it again."
  if (/not allowed|timed out/i.test(record.error ?? ""))
    return "The passkey request was cancelled or timed out. Continue to try again."
  return "Your upgrade stopped before it finished. Continue to try again."
}
