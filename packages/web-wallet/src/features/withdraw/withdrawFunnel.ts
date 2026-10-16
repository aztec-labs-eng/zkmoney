import type { IStorageAdapter, WithdrawalRecord } from "@obsidion/front-core"
import { fireEvent, type AnalyticsEvent, type AnalyticsProps } from "../../lib/analytics"
import { FunnelLatch, milestoneTransitions } from "../../lib/funnelLatch"

/**
 * L1-leg funnel reporting for withdrawals. The tracker's phases and timestamps live in the
 * persisted record (`phaseEnteredAt` = when finalizing_l1 began, untouched by the `done` patch;
 * `endTime` = terminal stamp), so durations survive reloads — an L1 wait typically outlives the
 * tab. What must NOT survive twice is the report itself, so the reported phases latch per
 * withdrawal's random localId (`FunnelLatch`), pruned to ids still in the store. Only phase names
 * and durations are emitted — never the recipient, amount, or any hash.
 */

const REPORTED_KEY = "analytics.withdrawFunnel"
const PHASES = ["finalizing_l1", "done"] as const

/** Highest phase already reported per localId. */
export type ReportedPhases = Record<string, "finalizing_l1" | "done">

/** Phases past the L1 release: the finalization the funnel measures has happened. */
const RELEASED: ReadonlySet<WithdrawalRecord["phase"]> = new Set<WithdrawalRecord["phase"]>([
  "done",
  "swapping",
  "recoverable",
  "recovered",
])

/** What a withdrawal record's burn pays for, as the exit events' `kind` reports it. */
export function withdrawKind(r: WithdrawalRecord): "withdraw" | "savings" | "paylink" {
  return r.skyMove ? "savings" : r.source === "paylink" ? "paylink" : "withdraw"
}

/** A user's own cash-out. A legacy split withdrawal counts once, by its funds leg. */
const isUserWithdrawal = (r: WithdrawalRecord) =>
  withdrawKind(r) === "withdraw" && !r.intent && r.groupLeg !== "gas"

export interface FunnelEvent {
  event: Extract<AnalyticsEvent, `withdraw_final${string}`>
  props: AnalyticsProps
}

function readyProps(r: WithdrawalRecord): AnalyticsProps {
  return {
    since_confirm_ms: r.phaseEnteredAt !== undefined ? r.phaseEnteredAt - r.startTime : undefined,
  }
}

function finalizedProps(r: WithdrawalRecord): AnalyticsProps {
  return {
    l1_wait_ms:
      r.endTime !== undefined && r.phaseEnteredAt !== undefined
        ? r.endTime - r.phaseEnteredAt
        : undefined,
    total_ms: r.endTime !== undefined ? r.endTime - r.startTime : undefined,
  }
}

/**
 * Events owed for the current records against what was already reported. A `done` record that was
 * never seen entering finalizing_l1 (tab closed through the whole L1 leg) reports both steps at
 * once — the record's timestamps carry the durations regardless of when we look.
 */
export function withdrawTransitions(
  records: WithdrawalRecord[],
  reported: ReportedPhases,
): { events: FunnelEvent[]; next: ReportedPhases } {
  return milestoneTransitions(
    records,
    reported,
    PHASES,
    // A rescan's timestamps are the burn's, not this session's: nothing to measure.
    (r) =>
      r.rebuilt || !isUserWithdrawal(r)
        ? undefined
        : {
            id: r.localId,
            reached:
              r.phase === "finalizing_l1"
                ? "finalizing_l1"
                : RELEASED.has(r.phase)
                ? "done"
                : undefined,
          },
    (r, phase): FunnelEvent =>
      phase === "finalizing_l1"
        ? { event: "withdraw_finalization_ready", props: readyProps(r) }
        : { event: "withdraw_finalized", props: finalizedProps(r) },
  )
}

const latches = new WeakMap<IStorageAdapter, FunnelLatch<ReportedPhases[string]>>()

/** Diff the records against the persisted reported map, emit what's owed, persist the new map. */
export function reportWithdrawFunnel(records: WithdrawalRecord[], storage: IStorageAdapter): void {
  let latch = latches.get(storage)
  if (!latch) latches.set(storage, (latch = new FunnelLatch(REPORTED_KEY, storage, PHASES)))
  void latch.update(
    (reported) => withdrawTransitions(records, reported),
    (events) => {
      for (const e of events) fireEvent(e.event, e.props)
    },
  )
}
