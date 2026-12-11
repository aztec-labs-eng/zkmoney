import { Modal } from "../ui/parts/Modal"
import { useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { useAnalytics } from "../lib/analytics"
import { reportIncludesPasskey, reportReference } from "@obsidion/wallet-features/errorCatalog.copy"
import { useErrorModal } from "./errorModal"
import { copyErrorReport, sendErrorReport } from "./shareErrorReport"
import words from "./ErrorModalHost.copy"
import type { Network } from "@obsidion/core/constants"

/**
 * The failure on screen in the page's error modal, over every route. The boot failure screen and
 * the app each mount one, never together, and both show the same queue. A copied report is stamped
 * with `now`. `exit` is a way off the page under the modal, offered in it: the modal sits in the
 * top layer, so nothing on the page can be reached while it is open.
 */
export function ErrorModalHost({
  network,
  now,
  exit,
}: {
  network: Network
  now: () => number
  exit?: { label: string; run: () => void }
}) {
  const analytics = useAnalytics()
  const errors = useErrorModal()
  const payload = useStore(errors.shown, (shown) => shown[0])
  const [copyLabel, setCopyLabel] = useState<string>(words.copy)
  const [reportLabel, setReportLabel] = useState<string>(words.report)

  if (!payload) return null

  const dismiss = () => {
    setCopyLabel(words.copy)
    setReportLabel(words.report)
    errors.dismiss()
  }
  // Clipboard denied: the label stays.
  const copy = () =>
    bestEffort(
      "unknown",
      copyErrorReport(payload, network, now()).then(() => setCopyLabel(words.copied)),
    )
  const report = async () => {
    setReportLabel(words.sending)
    setReportLabel((await sendErrorReport(payload, analytics)) ? words.sent : words.failed)
  }

  return (
    <Modal
      variant="bare"
      role="alertdialog"
      label={payload.title}
      className="ww-error-modal"
      onClose={dismiss}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <span
          className="zkm-type-title-sm"
          style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
        >
          {payload.title}
        </span>
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={words.close} onClick={dismiss} />
      </div>
      <span
        style={{
          color: "var(--text-secondary)",
          fontFamily: "var(--font-body)",
          fontSize: 15,
          // RPC and viem messages routinely carry a URL or a 66-character hash.
          overflowWrap: "anywhere",
        }}
      >
        {payload.message}
      </span>
      {payload.link && (
        <a
          href={payload.link.href}
          target="_blank"
          rel="noreferrer"
          style={{ color: "var(--text-primary)", fontFamily: "var(--font-body)", fontSize: 15 }}
        >
          {payload.link.label}
        </a>
      )}
      {payload.detail && (
        <span
          style={{
            color: "var(--text-secondary)",
            opacity: 0.7,
            fontFamily: "var(--font-body)",
            fontSize: 12,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            maxHeight: 120,
            overflowY: "auto",
          }}
        >
          {payload.detail}
        </span>
      )}
      {payload.retry && (
        <PrimaryGradientButton
          title={payload.retry.label}
          onClick={() => {
            const { run } = payload.retry!
            dismiss()
            run()
          }}
        />
      )}
      {exit && (
        <PrimaryGradientButton title={exit.label} buttonStyle="secondary" onClick={exit.run} />
      )}
      {payload.showReport && (
        <>
          <div style={{ display: "flex", gap: 12 }}>
            <PrimaryGradientButton
              title={copyLabel}
              buttonStyle="secondary"
              onClick={() => void copy()}
              style={{ flex: 1 }}
            />
            <PrimaryGradientButton
              title={reportLabel}
              isDisabled={reportLabel !== words.report}
              onClick={() => void report()}
              style={{ flex: 1 }}
            />
          </div>
          <span
            style={{
              color: "var(--text-secondary)",
              fontFamily: "var(--font-body)",
              fontSize: 12,
            }}
          >
            {payload.diagnostics ? reportIncludesPasskey : words.reportIncludes}
          </span>
          {payload.diagnostics && (
            <span
              data-testid="error-report-reference"
              style={{
                color: "var(--text-secondary)",
                fontFamily: "var(--font-body)",
                fontSize: 12,
              }}
            >
              {reportReference} {payload.diagnostics.reference}
            </span>
          )}
        </>
      )}
    </Modal>
  )
}
