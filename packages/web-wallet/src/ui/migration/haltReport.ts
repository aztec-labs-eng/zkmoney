import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { useState } from "react"
import { useDemoMode, type DemoMode } from "../../dev/demoFlag"
import { reportEnv } from "../../errors/errorModal"
import { sendErrorReport } from "../../errors/shareErrorReport"
import { useAnalytics, type Analytics } from "../../lib/analytics"

/**
 * What names a halted upgrade in a bug report: the halt, the phase it stopped in, and the state of
 * each transaction the run sent. Never a hash or the error's message, which can carry account details.
 */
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

/** Sends the halted run's id and the device to the bug reports; whether they took it. */
export const sendHaltReport = (
  analytics: Analytics,
  demo: Pick<DemoMode, "active">,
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
    demo,
  )

type HaltReportStatus = "idle" | "sending" | "sent" | "failed"

/**
 * The report of the halt a record names. Another run's stop, or a new halt of the same run, reads
 * as unsent; a send that finishes after another report started leaves that report alone.
 */
export function useHaltReport(record: MetadataMigrationRecord | null) {
  const analytics = useAnalytics()
  const demo = useDemoMode()
  const [report, setReport] = useState<{ key: string; status: Exclude<HaltReportStatus, "idle"> }>()
  const key = record ? `${record.id}/${haltId(record)}` : undefined
  const status: HaltReportStatus = report && report.key === key ? report.status : "idle"
  const send = async () => {
    if (!record || !key) return
    setReport({ key, status: "sending" })
    const sent = await sendHaltReport(analytics, demo, record)
    setReport((current) =>
      current?.key === key ? { key, status: sent ? "sent" : "failed" } : current,
    )
  }
  return { status, send }
}
