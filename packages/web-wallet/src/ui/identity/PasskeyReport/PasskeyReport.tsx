import { useState } from "react"
import { passkeyDiagnosticsText } from "@obsidion/passkey-web"
import words from "@obsidion/wallet-features/identity/PasskeyReport/PasskeyReport.copy"
import { useAnalytics } from "../../../lib/analytics"
import { reportEnv } from "../../../errors/errorModal"
import { sendErrorReport } from "../../../errors/shareErrorReport"
import { useSubmit, writeClipboard } from "../../parts/hooks"
import styles from "./PasskeyReport.module.css"

/**
 * Copy details and Send report under a passkey refusal or failure: the passkey snapshot of the
 * attempt behind `error` as text to paste, or as a report with the error. Either shows the
 * snapshot's reference, the same for both. It reads no **Session**, since a refusal can come before
 * one opens. Sending needs no account and no analytics answer: the click is the consent, as on the
 * error modal's Report.
 */
export function PasskeyReport({
  error,
  report,
}: {
  /** The error the sheet shows; the snapshot is the attempt's that ended with it. */
  error: unknown
  /** The report's words, and the error whose name and frames it sends. */
  report: { title: string; message: string; context: string; error?: Error }
}) {
  const analytics = useAnalytics()
  const { tracker } = analytics.passkeys
  const [copied, setCopied] = useState(false)
  const [reference, setReference] = useState<string>()
  // Taken at the click, so the capabilities read has had the time the sheet was open to answer.
  const snapshot = () => {
    const diagnostics = tracker.diagnostics(error)
    setReference(diagnostics.reference)
    return diagnostics
  }
  const { status, submit } = useSubmit(() =>
    sendErrorReport({ ...report, env: reportEnv(tracker), diagnostics: snapshot() }, analytics),
  )
  return (
    <div className={styles.report} data-testid="passkey-report-actions">
      <div className={styles.actions}>
        <button
          type="button"
          className="zkm-btn-reset ww-invite__link ww-escape__report"
          data-testid="passkey-copy-details"
          onClick={() => void writeClipboard(passkeyDiagnosticsText(snapshot())).then(setCopied)}
        >
          {copied ? words.copied : words.copy}
        </button>
        <button
          type="button"
          className="zkm-btn-reset ww-invite__link ww-escape__report"
          data-testid="passkey-send-report"
          disabled={status === "sending" || status === "sent"}
          onClick={() => void submit()}
        >
          {status === "sending" ? words.sending : status === "sent" ? words.sent : words.send}
        </button>
      </div>
      {reference && (
        <p
          className="ww-paylink-summary__caption ww-passkey-refusal__message"
          data-testid="passkey-report-reference"
        >
          {words.reference} {reference}
        </p>
      )}
      {status === "failed" && (
        <p
          role="alert"
          className="ww-paylink-summary__caption ww-passkey-refusal__message"
          data-testid="passkey-report-failed"
        >
          {words.failed}
        </p>
      )}
    </div>
  )
}
