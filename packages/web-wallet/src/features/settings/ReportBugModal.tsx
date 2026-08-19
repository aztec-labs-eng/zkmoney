import { useRef, useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { FormError, FormModal } from "./FormModal"
import { TextAreaField } from "./settingsRows"
import { ATTACHMENT_ACCEPT, REPORT_TEXT_MAX, submitBugReport, validateAttachment } from "./submit"

function fileSizeLabel(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Bug-report form over Settings: description (required), one optional image attachment. Build,
 * network, account identifiers and user agent ride the submission silently — never balances or
 * transaction data (see bugReportContext).
 */
export function ReportBugModal(props: { onClose: () => void; onSubmitted: () => void }) {
  const [description, setDescription] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const pick = (picked: File | undefined) => {
    if (!picked) return
    const error = validateAttachment(picked)
    setFileError(error)
    setFile(error ? null : picked)
  }

  const send = async () => {
    setBusy(true)
    setFailed(false)
    const ok = await submitBugReport({ description, attachment: file ?? undefined })
    setBusy(false)
    if (ok) props.onSubmitted()
    else setFailed(true)
  }

  return (
    <FormModal title="Report a bug" onClose={props.onClose}>
      <div className="ww-settings-form__body">
        <TextAreaField
          label="Describe the bug"
          value={description}
          onChange={setDescription}
          placeholder="e.g. Balance not updating"
          maxLength={REPORT_TEXT_MAX}
        />
        <div className="ww-attach">
          <span className="zkm-field__label">Attach file</span>
          <input
            ref={inputRef}
            type="file"
            accept={ATTACHMENT_ACCEPT}
            style={{ display: "none" }}
            data-testid="bug-attachment-input"
            onChange={(e) => {
              pick(e.target.files?.[0])
              e.target.value = ""
            }}
          />
          {file ? (
            <div className="ww-attach__chip" data-testid="bug-attachment-chip">
              <Icon name="photo" size={16} color="var(--text-secondary)" />
              <span className="ww-attach__name">{file.name}</span>
              <span className="ww-attach__size">{fileSizeLabel(file.size)}</span>
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-attach__remove"
                aria-label="Remove file"
                onClick={() => setFile(null)}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-attach__select"
              onClick={() => inputRef.current?.click()}
            >
              <Icon name="photo" size={16} />
              Select file
            </button>
          )}
          {fileError && <FormError>{fileError}</FormError>}
        </div>
        {failed && (
          <FormError>Couldn't send your report. Check your connection and try again.</FormError>
        )}
        <PrimaryGradientButton
          title="Submit"
          isDisabled={description.trim() === ""}
          isLoading={busy}
          onClick={() => void send()}
        />
      </div>
    </FormModal>
  )
}
