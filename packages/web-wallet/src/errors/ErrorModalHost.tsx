import { Modal } from "../ui/parts/Modal"
import { useState } from "react"
import type { Page } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { useAnalytics } from "../lib/analytics"
import { reportIncludesPasskey, reportReference } from "@obsidion/wallet-features/errorCatalog.copy"
import { useCopy } from "../ui/parts/hooks"
import { useErrorModal, type ErrorModalPayload } from "./errorModal"
import { errorReportText, sendErrorReport } from "./shareErrorReport"
import words from "./ErrorModalHost.copy"
import type { Network } from "@obsidion/core/constants"

export function ErrorModalHost({
  network,
  clock,
  exit,
}: {
  network: Network
  clock: Pick<Page, "now" | "seconds">
  exit?: { label: string; run: () => void }
}) {
  const errors = useErrorModal()
  const payload = useStore(errors.shown, (shown) => shown[0])
  const [current, setCurrent] = useState({ payload, key: 0 })
  if (current.payload !== payload) setCurrent({ payload, key: current.key + 1 })

  if (!payload) return null

  const dismiss = () => errors.dismiss()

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
        <ReportActions key={current.key} payload={payload} network={network} clock={clock} />
      )}
    </Modal>
  )
}

function ReportActions({
  payload,
  network,
  clock,
}: {
  payload: ErrorModalPayload
  network: Network
  clock: Pick<Page, "now" | "seconds">
}) {
  const analytics = useAnalytics()
  const { copied, copy: copyText } = useCopy(clock)
  const [reportLabel, setReportLabel] = useState<string>(words.report)
  const copy = () => copyText(errorReportText(payload, network, clock.now()))
  const report = async () => {
    setReportLabel(words.sending)
    setReportLabel((await sendErrorReport(payload, analytics)) ? words.sent : words.failed)
  }

  return (
    <>
      <div style={{ display: "flex", gap: 12 }}>
        <PrimaryGradientButton
          title={copied ? words.copied : words.copy}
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
  )
}
