import { useState } from "react"
import { sendCampaignErrorReport, type CampaignReportContext } from "../lib/errorReport"

/** One-shot "Report this issue" link for error sheets. The click IS the consent; the send is
 * fire-and-forget, so the sent state reflects dispatch, not server receipt. */
export function ReportErrorLink({
  context,
  title,
  error,
}: {
  context: CampaignReportContext
  title: string
  error: unknown
}) {
  const [sent, setSent] = useState(false)
  if (sent) return <p className="lcw-report-sent">✓ Report sent</p>
  return (
    <>
      <button
        className="lcw-textlink"
        onClick={() => {
          sendCampaignErrorReport({ context, title, error })
          setSent(true)
        }}
      >
        Report this issue
      </button>
      <span className="lcw-helper">
        The report includes your device type, OS, browser and passkey provider.
      </span>
    </>
  )
}
