import { useEffect } from "react"
import { UpgradeActivity, type MetadataMigrationRecord } from "@obsidion/front-core"
import { fireEvent, type AnalyticsEvent, type AnalyticsProps } from "../../lib/analytics"
import { FunnelLatch, milestoneTransitions } from "../../lib/funnelLatch"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

/**
 * Upgrade funnel: started → arriving → done, once per run. The run's own stamps carry the times, so
 * a step missed while the tab was closed reports on a later load. Only seconds and counts are sent.
 */

const REPORTED_KEY = "analytics.upgradeFunnel"
const MILESTONES = ["started", "arriving", "done"] as const
type Milestone = (typeof MILESTONES)[number]

const EVENTS = {
  started: "upgrade_started",
  arriving: "upgrade_arriving",
  done: "upgrade_done",
} as const satisfies Record<Milestone, AnalyticsEvent>

/** A run as the funnel reads it: its record, and how many of its batches were sent. */
export interface UpgradeFunnelRun {
  key: string
  record: MetadataMigrationRecord
  batches?: number
}

function liveSource(record: MetadataMigrationRecord): boolean {
  try {
    return (JSON.parse(record.plan ?? "{}") as { sourceState?: string }).sourceState === "live"
  } catch {
    return false
  }
}

export interface UpgradeFunnelEvent {
  event: (typeof EVENTS)[Milestone]
  props: AnalyticsProps
}

/** `started` is the user's start, so only the later steps carry the time since it. */
export function upgradeTransitions(
  runs: readonly UpgradeFunnelRun[],
  reported: Readonly<Record<string, Milestone>>,
): { events: UpgradeFunnelEvent[]; next: Record<string, Milestone> } {
  return milestoneTransitions(
    runs,
    reported,
    MILESTONES,
    // A run started before the stamps has no start to measure from.
    ({ key, record }) =>
      record.startedAt === undefined
        ? undefined
        : {
            id: key,
            reached: record.doneAt ? "done" : record.arrivingAt ? "arriving" : "started",
          },
    (run, milestone): UpgradeFunnelEvent => {
      const at = milestone === "done" ? run.record.doneAt : run.record.arrivingAt
      return {
        event: EVENTS[milestone],
        props:
          milestone === "started" || at === undefined
            ? {}
            : {
                elapsed_s: Math.max(0, Math.round((at - run.record.startedAt!) / 1000)),
                batches: run.batches,
                approvals: run.record.approvals?.total,
              },
      }
    },
  )
}

/** What this page reported; a reload starts with a new one, from storage alone. */
export const upgradeFunnelLatch = () =>
  new FunnelLatch<Milestone>(REPORTED_KEY, webStorage, MILESTONES)
const pageLatch = upgradeFunnelLatch()

/**
 * Emits what each of the account's runs reached since the last report. A report that outlives a
 * switch to another account changes nothing: its runs are not that account's.
 */
export async function reportUpgradeFunnel(
  activity = UpgradeActivity.get(webStorage),
  latch = pageLatch,
): Promise<void> {
  try {
    const scope = getActiveStorageId()
    const runs: UpgradeFunnelRun[] = []
    for (const key of await activity.runs()) {
      const raw = await webStorage.getItem(key)
      if (!raw) continue
      const record = JSON.parse(raw) as MetadataMigrationRecord
      // Activity lists refund batches only; a live source's withdrawals go uncounted.
      const batches = liveSource(record)
        ? undefined
        : activity.items().filter((item) => item.run === key && item.state !== "planned").length
      runs.push({ key, record, batches })
    }
    await latch.update(
      (reported) =>
        getActiveStorageId() === scope ? upgradeTransitions(runs, reported) : undefined,
      (events) => {
        for (const e of events) fireEvent(e.event, e.props)
      },
    )
  } catch {
    // Analytics must never break the upgrade.
  }
}

/** Reports the upgrade funnel each time the account's upgrade activity loads. */
export function useUpgradeFunnel(): void {
  useEffect(() => {
    const activity = UpgradeActivity.get(webStorage)
    const report = () => void reportUpgradeFunnel(activity)
    if (activity.loaded()) report()
    return activity.onChanged(report)
  }, [])
}
