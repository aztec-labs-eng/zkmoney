import type { ReportedPhases } from "./withdrawFunnel"
import type { WithdrawalRecord } from "../../core/services/bridge/types"

const RELEASED: ReadonlySet<WithdrawalRecord["phase"]> = new Set<WithdrawalRecord["phase"]>([
  "done",
  "swapping",
  "bridging",
  "recoverable",
  "recovered",
])

export function withdrawKind(r: WithdrawalRecord): "withdraw" | "savings" | "paylink" {
  return r.skyMove || r.vaultMove ? "savings" : r.source === "paylink" ? "paylink" : "withdraw"
}

const isUserWithdrawal = (r: WithdrawalRecord) =>
  withdrawKind(r) === "withdraw" && !r.intent && r.groupLeg !== "gas"

type FunnelProps = Record<string, number | string | undefined>

const assetOf = (r: WithdrawalRecord) => (r.executorUnwrap ? "eth" : "main")

export interface FunnelEvent {
  event: "withdraw_finalization_ready" | "withdraw_finalized"
  props: FunnelProps
}

function readyProps(r: WithdrawalRecord): FunnelProps {
  return {
    since_confirm_ms: r.phaseEnteredAt !== undefined ? r.phaseEnteredAt - r.startTime : undefined,
    asset: assetOf(r),
  }
}

function finalizedProps(r: WithdrawalRecord): FunnelProps {
  return {
    l1_wait_ms:
      r.endTime !== undefined && r.phaseEnteredAt !== undefined
        ? r.endTime - r.phaseEnteredAt
        : undefined,
    total_ms: r.endTime !== undefined ? r.endTime - r.startTime : undefined,
    asset: assetOf(r),
  }
}

export function withdrawTransitions(
  records: readonly WithdrawalRecord[],
  reported: ReportedPhases,
): { events: FunnelEvent[]; next: ReportedPhases } {
  const events: FunnelEvent[] = []
  const next: ReportedPhases = {}
  for (const r of records) {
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
      next[r.localId] = prior
    }
  }
  return { events, next }
}
