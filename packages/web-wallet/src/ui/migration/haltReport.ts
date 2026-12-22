import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { useState } from "react"
import { reportEnv } from "../../errors/errorModal"
import { sendErrorReport } from "../../errors/shareErrorReport"
import { useAnalytics, type Analytics } from "../../lib/analytics"

export function haltId(record: MetadataMigrationRecord): string {
  const tx = (hash?: string, status?: string) => (hash ? status ?? "unknown" : "none")
  return [
    record.halt ?? "none",
    record.haltedIn ?? "unknown",
    `bootstrap:${tx(record.bootstrapTx, record.bootstrapStatus)}`,
    `subscription:${tx(record.subscriptionTx, record.subscriptionStatus)}`,
    `allowance:${record.allowance}`,
    `funds:${record.fundsSent ? "sent" : "none"}`,
  ].join("/")
}

export const sendHaltReport = (
  analytics: Analytics,
  record: MetadataMigrationRecord,
): Promise<boolean> =>
  sendErrorReport(
    {
      title: "Upgrade halted",
      message: haltId(record),
      context: "migration",
      env: reportEnv(analytics.passkeys.tracker),
    },
    analytics,
  )

type HaltReportStatus = "idle" | "sending" | "sent" | "failed"

export function useHaltReport(record: MetadataMigrationRecord | null) {
  const analytics = useAnalytics()
  const [report, setReport] = useState<{ key: string; status: Exclude<HaltReportStatus, "idle"> }>()
  const key = record ? `${record.id}/${haltId(record)}` : undefined
  const status: HaltReportStatus = report && report.key === key ? report.status : "idle"
  const send = async () => {
    if (!record || !key) return
    setReport({ key, status: "sending" })
    const sent = await sendHaltReport(analytics, record)
    setReport((current) =>
      current?.key === key ? { key, status: sent ? "sent" : "failed" } : current,
    )
  }
  return { status, send }
}
