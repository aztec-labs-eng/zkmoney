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
