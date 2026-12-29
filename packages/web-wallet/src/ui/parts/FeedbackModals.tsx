import { Modal } from "./Modal"
import { useState, type ReactNode } from "react"
import {
  GlassRowCard,
  GradientText,
  GradientToggle,
  Icon,
  PrimaryGradientButton,
  SettingsRow,
  TopNavIconButton,
} from "@obsidion/web-ds"

import { bestEffort } from "@obsidion/core/errors"
import type { Network } from "@obsidion/core/constants"
import { sendBugReport, sendFeedback } from "../../lib/feedback"
import { useDemoMode } from "../../dev/demoFlag"
import { useAnalytics } from "../../lib/analytics"
import { BugReportSent, BugReportSentMark } from "./BugReportSent/BugReportSent"
import sentCopy from "./BugReportSent/BugReportSent.copy"
import { useSubmit } from "./hooks"
import copy from "./FeedbackModals.copy"
import usageDataCopy from "./usageData.copy"

/** The analytics consent behind Settings' usage data switch, read and saved by the caller. */
type UsageData = {
  analyticsConsent: boolean
  onAnalyticsConsent: (granted: boolean) => void
}

function Sheet({
  title,
  lead,
  onClose,
  children,
}: {
  title: string
  /** Shown above the title. */
  lead?: ReactNode
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Modal variant="bare" label={title} className="ww-modal--create ww-feedback" onClose={onClose}>
      <div className="ww-modal__close">
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      {lead}
      <GradientText
        className="ww-feedback__title"
        gradient="title"
        size={24}
        weight={700}
        style={{ textAlign: "center" }}
      >
        {title}
      </GradientText>
      {children}
    </Modal>
  )
}

function Thanks({ onClose }: { onClose: () => void }) {
  return (
    <>
      <div className="ww-feedback__thanks" role="status">
        <Icon name="check" size={36} color="var(--accent-green)" strokeWidth={2.5} />
        <span>{copy.thanks}</span>
      </div>
      <PrimaryGradientButton title={copy.done} onClick={onClose} />
    </>
  )
}

function SendFailed() {
  return (
    <p className="ww-feedback__error" role="alert">
      {copy.sendFailed}
    </p>
  )
}

/** Offered when the form opens with sharing off, and kept until it closes once turned on here. */
function UsageDataRow({ analyticsConsent, onAnalyticsConsent }: UsageData) {
  const [offered] = useState(!analyticsConsent)
  if (!offered) return null
  return (
    <GlassRowCard padding={16}>
      <SettingsRow
        icon="database"
        label={usageDataCopy.label}
        description={copy.usageDataWhy}
        trailing={<GradientToggle isOn={analyticsConsent} onChange={onAnalyticsConsent} />}
      />
    </GlassRowCard>
  )
}

// `as="div"` for groups of buttons: a <label> would forward clicks to the first one.
function Field({
  label,
  as: Tag = "label",
  children,
}: {
  label: string
  as?: "label" | "div"
  children: ReactNode
}) {
  return (
    <Tag className="ww-feedback__field">
      <span>{label}</span>
      {children}
    </Tag>
  )
}

export function FeedbackModal({ onClose, ...usageData }: { onClose: () => void } & UsageData) {
  const [rating, setRating] = useState<"good" | "bad">()
  const [text, setText] = useState("")
  const analytics = useAnalytics()
  const demo = useDemoMode()
  const { status, submit } = useSubmit(() =>
    sendFeedback({ kind: "feedback", rating, text }, analytics, demo),
  )

  return (
    <Sheet title={copy.feedback.title} onClose={onClose}>
      {status === "sent" ? (
        <Thanks onClose={onClose} />
      ) : (
        <>
          <div className="ww-feedback__body">
            <Field label={copy.feedback.rating} as="div">
              <div className="ww-feedback__rate">
                {(["good", "bad"] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    className="zkm-btn-reset ww-feedback__rate-btn"
                    data-active={rating === r || undefined}
                    aria-pressed={rating === r}
                    onClick={() => setRating(r)}
                  >
                    <Icon name={r === "good" ? "thumb-up" : "thumb-down"} size={16} />
                    {copy.feedback.rate[r]}
                  </button>
                ))}
              </div>
            </Field>
            <Field label={copy.feedback.more}>
              <textarea
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="sentences"
                spellCheck={true}
                className="ww-feedback__textarea zkm-field-focus"
                placeholder={copy.feedback.placeholder}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </Field>
            <UsageDataRow {...usageData} />
          </div>
          {status === "failed" && <SendFailed />}
          <PrimaryGradientButton
            title={copy.feedback.send}
            isLoading={status === "sending"}
            isDisabled={!rating && !text.trim()}
            onClick={submit}
          />
        </>
      )}
    </Sheet>
  )
}

/** `onSent` keeps the report the API accepted, by the id it gave it; the id names `network`. */
export function BugReportModal({
  onClose,
  onSent,
  network,
  ...usageData
}: {
  onClose: () => void
  onSent: (id: string, text: string) => Promise<void>
  network: Network
} & UsageData) {
  const [text, setText] = useState("")
  const [sent, setSent] = useState<string>()
  const analytics = useAnalytics()
  const demo = useDemoMode()
  const { status, submit } = useSubmit(async () => {
    const report = await sendBugReport(text, analytics, demo, network)
    if (report === undefined) return false
    // The email is out: a failed save must neither hold the sheet nor send the report again.
    await bestEffort("storage.unavailable", onSent(report.id, report.text))
    setSent(report.text)
    return true
  })

  if (sent !== undefined) {
    return (
      <Sheet title={sentCopy.title} lead={<BugReportSentMark />} onClose={onClose}>
        <BugReportSent text={sent} onClose={onClose} />
      </Sheet>
    )
  }
  return (
    <Sheet title={copy.bug.title} onClose={onClose}>
      <div className="ww-feedback__body">
        <Field label={copy.bug.describe}>
          <textarea
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="sentences"
            spellCheck={true}
            className="ww-feedback__textarea zkm-field-focus"
            placeholder={copy.bugPlaceholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        {/* Screenshot attachment needs multipart through the svc proxy + Mailgun — ULT-778.
        <Field label="Attach file">
          <span className="ww-feedback__file">
            <Icon name="image-upload" size={16} />
            {file?.name ?? "Select file"}
          </span>
          <input
            type="file"
            accept="image/*"
            className="ww-feedback__file-input"
            onChange={(e) => setFile(e.target.files?.[0])}
          />
        </Field>
        */}
        <UsageDataRow {...usageData} />
      </div>
      {status === "failed" && <SendFailed />}
      <PrimaryGradientButton
        title={copy.bug.submit}
        isLoading={status === "sending"}
        isDisabled={!text.trim()}
        onClick={submit}
      />
    </Sheet>
  )
}
