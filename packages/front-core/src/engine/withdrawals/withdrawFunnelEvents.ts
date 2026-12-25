import type { ReportedPhases } from "./withdrawFunnel"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import { withdrawalRecipients } from "../../core/services/bridge/withdrawalRecipients"

/**
 * L1-leg funnel reporting for withdrawals. The tracker's phases and timestamps live in the
 * persisted record (`phaseEnteredAt` = when finalizing_l1 began, kept as the record ends;
 * `endTime` = when its last release ran), so durations survive reloads — an L1 wait typically
 * outlives the tab. What must NOT survive twice is the report itself, so each record's reported
 * phase is saved, keyed by its random localId, in the write that decides what to emit. Only phase
 * names and durations are emitted — never the recipient, amount, or any hash.
 */

/** Phases past the L1 release: the finalization the funnel measures has happened. */
const RELEASED: ReadonlySet<WithdrawalRecord["phase"]> = new Set<WithdrawalRecord["phase"]>([
  "done",
  "swapping",
  "bridging",
  "recoverable",
  "recovered",
])

/** What a withdrawal record's burn pays for, as the exit events' `kind` reports it. */
export function withdrawKind(r: WithdrawalRecord): "withdraw" | "savings" | "paylink" {
  return r.skyMove || r.vaultMove ? "savings" : r.source === "paylink" ? "paylink" : "withdraw"
}

/** A user's own cash-out. A legacy split withdrawal counts once, by its funds leg. */
const isUserWithdrawal = (r: WithdrawalRecord) =>
  withdrawKind(r) === "withdraw" && !r.intent && r.groupLeg !== "gas"

/** Durations in ms; undefined where a timestamp is missing. */
type FunnelProps = Record<string, number | undefined>

export interface FunnelEvent {
  event: "withdraw_finalization_ready" | "withdraw_finalized"
  props: FunnelProps
}

function readyProps(r: WithdrawalRecord): FunnelProps {
  return {
    since_confirm_ms: r.phaseEnteredAt !== undefined ? r.phaseEnteredAt - r.startTime : undefined,
  }
}

/**
 * From when the wallet saw a withdrawal wait on L1 to its last release. Undefined where the release
 * came first, since `unspentAt` is set only once L1 was read before it, and for an escrow's
 * withdrawal, which ends with its leg.
 */
function l1Wait(r: WithdrawalRecord): number | undefined {
  if (r.unspentAt === undefined || r.phaseEnteredAt === undefined || r.endTime === undefined)
    return undefined
  const wait = r.endTime - r.phaseEnteredAt
  return wait < 0 || withdrawalRecipients(r).viaEscrow ? undefined : wait
}

function finalizedProps(r: WithdrawalRecord): FunnelProps {
  return {
    l1_wait_ms: l1Wait(r),
    total_ms: r.endTime !== undefined ? r.endTime - r.startTime : undefined,
  }
}

/**
 * Events owed for the current records against what was already reported. A `done` record that was
 * never seen entering finalizing_l1 (tab closed through the whole L1 leg) reports both steps at
 * once — the record's timestamps carry the durations regardless of when we look.
 */
export function withdrawTransitions(
  records: readonly WithdrawalRecord[],
  reported: ReportedPhases,
): { events: FunnelEvent[]; next: ReportedPhases } {
  const events: FunnelEvent[] = []
  const next: ReportedPhases = {}
  for (const r of records) {
    // A rescan's timestamps are the burn's, not this session's: nothing to measure.
    if (r.rebuilt || !isUserWithdrawal(r)) continue
    const prior = reported[r.localId]
    if (r.phase === "finalizing_l1") {
      if (prior === undefined)
        events.push({ event: "withdraw_finalization_ready", props: readyProps(r) })
      next[r.localId] = "finalizing_l1"
    } else if (RELEASED.has(r.phase)) {
      if (prior === undefined)
        events.push({ event: "withdraw_finalization_ready", props: readyProps(r) })
      if (prior !== "done") events.push({ event: "withdraw_finalized", props: finalizedProps(r) })
      next[r.localId] = "done"
    } else if (prior !== undefined) {
      // Reorg demoted the record below finalizing_l1 — keep the mark so re-entry doesn't re-report.
      next[r.localId] = prior
    }
  }
  return { events, next }
}
