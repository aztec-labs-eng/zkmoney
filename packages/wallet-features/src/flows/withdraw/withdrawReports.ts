/** The analytics a session owes from its withdrawals: the withdraw funnel and link claims. */
import {
  bestEffort,
  type ClaimReportPage,
  reportPaylinkClaims,
  task,
  type OwedClaims,
  type PlatformTelemetry,
  type Task,
  type WithdrawFunnel,
  type WithdrawalRecord,
  type Withdrawals,
  withdrawTransitions,
} from "@obsidion/front-core/headless"

/**
 * Reports both each time the withdrawals change, once they are read: before that, an expired claim
 * whose burn mined would be dropped unsent. Each report fires an event once, on durable state, so a
 * report again finds nothing new. An L1 leg that completed while the wallet was closed is reported
 * from the record's own timestamps.
 */
export function withdrawReports({
  page,
  withdrawals,
  funnel,
  claims,
  telemetry,
}: {
  page: ClaimReportPage
  withdrawals: Pick<Withdrawals, "list">
  funnel: WithdrawFunnel
  claims: OwedClaims
  telemetry: Pick<PlatformTelemetry, "event">
}): Task {
  return task("withdrawReports", {
    needs: {},
    on: { list: withdrawals.list },
    every: "once",
    run: async ({ list: { records, hydrated } }) => {
      if (!hydrated) return
      await Promise.all([
        reportWithdrawFunnel(telemetry, records, funnel),
        reportPaylinkClaims(page, records, claims),
      ])
    },
  })
}

/** Diff the records against their saved phases, save the new ones, and emit what's owed once saved. */
export async function reportWithdrawFunnel(
  telemetry: Pick<PlatformTelemetry, "event">,
  records: readonly WithdrawalRecord[],
  funnel: WithdrawFunnel,
): Promise<void> {
  const events = await bestEffort(
    "unknown",
    funnel.report(
      records.map((r) => r.localId),
      (reported) => withdrawTransitions(records, reported),
    ),
  )
  for (const e of events ?? []) telemetry.event(e.event, e.props)
}
