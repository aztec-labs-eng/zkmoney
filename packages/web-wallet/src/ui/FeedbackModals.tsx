import { useState, type ReactNode } from "react"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"

// ponytail: UI-only placeholders — submit shows thanks, no backend. Wire to zkmoney-api when it lands.

function Sheet({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal ww-modal--create ww-feedback" onClick={(e) => e.stopPropagation()}>
        <div className="ww-modal__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          {title}
        </GradientText>
        {children}
      </div>
    </div>
  )
}

function Thanks({ onClose }: { onClose: () => void }) {
  return (
    <>
      <div className="ww-feedback__thanks" role="status">
        <Icon name="check" size={36} color="var(--accent-green)" strokeWidth={2.5} />
        <span>Got it.</span>
      </div>
      <PrimaryGradientButton title="Done" onClick={onClose} />
    </>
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

export function FeedbackModal({ onClose }: { onClose: () => void }) {
  const [rating, setRating] = useState<"good" | "bad">()
  const [text, setText] = useState("")
  const [submitted, setSubmitted] = useState(false)

  return (
    <Sheet title="Help us improve zk.money" onClose={onClose}>
      {submitted ? (
        <Thanks onClose={onClose} />
      ) : (
        <>
          <div className="ww-feedback__body">
            <Field label="How do you find the wallet?" as="div">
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
                    {r === "good" ? "Good" : "Bad"}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Anything else you'd like to share?">
              <textarea
                className="ww-feedback__textarea"
                placeholder="e.g. Request a feature"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </Field>
          </div>
          <PrimaryGradientButton title="Send feedback" onClick={() => setSubmitted(true)} />
        </>
      )}
    </Sheet>
  )
}

export function BugReportModal({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("")
  const [file, setFile] = useState<File>()
  const [submitted, setSubmitted] = useState(false)

  return (
    <Sheet title="Report a bug" onClose={onClose}>
      {submitted ? (
        <Thanks onClose={onClose} />
      ) : (
        <>
          <div className="ww-feedback__body">
            <Field label="Describe the bug">
              <textarea
                className="ww-feedback__textarea"
                placeholder="e.g. Balance not updating"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </Field>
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
          </div>
          <PrimaryGradientButton title="Submit" onClick={() => setSubmitted(true)} />
        </>
      )}
    </Sheet>
  )
}
