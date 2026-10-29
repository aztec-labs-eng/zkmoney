import { Modal } from "./Modal"
import { useState, type ReactNode } from "react"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"

import { sendFeedback, type ContactChannel } from "../lib/feedback"

function Sheet({
  title,
  wide,
  onBack,
  onClose,
  children,
}: {
  title: string
  wide?: boolean
  onBack?: () => void
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Modal
      variant="bare"
      label={title}
      className={`ww-modal--create ww-feedback${wide ? " ww-feedback--wide" : ""}`}
      onClose={onClose}
    >
      {onBack && (
        <div className="ww-modal__back">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={onBack} />
        </div>
      )}
      <div className="ww-modal__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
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

function Thanks({ onClose, children = "Got it." }: { onClose: () => void; children?: ReactNode }) {
  return (
    <>
      <div className="ww-feedback__thanks" role="status">
        <Icon name="check" size={36} color="var(--accent-green)" strokeWidth={2.5} />
        <span>{children}</span>
      </div>
      <PrimaryGradientButton title="Done" onClick={onClose} />
    </>
  )
}

function useSubmit(send: () => Promise<boolean>) {
  const [status, setStatus] = useState<"idle" | "sending" | "failed" | "sent">("idle")
  const submit = async () => {
    setStatus("sending")
    setStatus((await send()) ? "sent" : "failed")
  }
  return { status, submit }
}

function SendFailed() {
  return (
    <p className="ww-feedback__error" role="alert">
      Couldn't send — please try again.
    </p>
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
  const { status, submit } = useSubmit(() => sendFeedback({ kind: "feedback", rating, text }))

  return (
    <Sheet title="Help us improve zk.money" onClose={onClose}>
      {status === "sent" ? (
        <Thanks onClose={onClose} />
      ) : (
        <>
          <div className="ww-feedback__body">
            <Field label="How are you liking zk.money?" as="div">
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
            <Field label="What other feedback do you have?">
              <textarea
                className="ww-feedback__textarea"
                placeholder="A feature you want, something that felt slow or confusing, or anything that would make zk.money better."
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </Field>
          </div>
          {status === "failed" && <SendFailed />}
          <PrimaryGradientButton
            title="Send feedback"
            isLoading={status === "sending"}
            isDisabled={!rating && !text.trim()}
            onClick={submit}
          />
        </>
      )}
    </Sheet>
  )
}

export const REASON_OPTIONS = [
  "Saw it on X and wanted to try it",
  "Paying friends privately",
  "Keeping my balance private",
  "Someone sent me a payment link",
  "A private place to save",
  "Moving funds off an exchange",
  "Trying Aztec",
  "I used zk.money before",
  "Something else",
]

export const KEEP_OPTIONS = [
  "Private payments to friends",
  "Earning on my savings",
  "Payment links",
  "Bank transfers in and out",
  "Buying ETH or BTC",
  "A mobile app",
  "Lower fees",
  "Something else",
]

function Chips({
  options,
  picked,
  onChange,
}: {
  options: string[]
  picked: string[]
  onChange: (picked: string[]) => void
}) {
  return (
    <div className="ww-survey__chips">
      {options.map((option) => (
        <button
          key={option}
          type="button"
          className="zkm-btn-reset ww-survey__chip"
          data-active={picked.includes(option) || undefined}
          aria-pressed={picked.includes(option)}
          onClick={() =>
            onChange(
              picked.includes(option) ? picked.filter((o) => o !== option) : [...picked, option],
            )
          }
        >
          {option}
        </button>
      ))}
    </div>
  )
}

const CHANNELS: { id: ContactChannel; label: string }[] = [
  { id: "telegram", label: "Telegram" },
  { id: "signal", label: "Signal" },
]

/** The Home user survey: why people came, what keeps them, and who will talk to us. */
export function SurveyModal({
  tag,
  onClose,
  onSent,
}: {
  tag?: string
  onClose: () => void
  onSent: () => void
}) {
  const [reason, setReason] = useState<string[]>([])
  const [keep, setKeep] = useState<string[]>([])
  const [today, setToday] = useState("")
  const [text, setText] = useState("")
  const [tipTag, setTipTag] = useState(tag ? `@${tag}` : "")
  const [channel, setChannel] = useState<ContactChannel>()
  const [handle, setHandle] = useState("")
  const { status, submit } = useSubmit(async () => {
    const sent = await sendFeedback({
      kind: "survey",
      reason,
      keep,
      today,
      text,
      tipTag,
      contact: channel && { channel, handle },
    })
    if (sent) onSent()
    return sent
  })
  const [step, setStep] = useState(0)
  const steps: { question: string; field: ReactNode; next: string; canNext: boolean }[] = [
    {
      question: "Why did you first come to zk.money? Pick any.",
      field: <Chips options={REASON_OPTIONS} picked={reason} onChange={setReason} />,
      next: "Next",
      canNext: reason.length > 0,
    },
    {
      question: "What would keep you coming back? Pick any.",
      field: <Chips options={KEEP_OPTIONS} picked={keep} onChange={setKeep} />,
      next: "Next",
      canNext: keep.length > 0,
    },
    {
      question: "How is the app working for you today?",
      field: (
        <textarea
          className="ww-feedback__textarea ww-survey__textarea"
          aria-label="How is the app working for you today?"
          placeholder="What works, what's slow or confusing."
          value={today}
          onChange={(e) => setToday(e.target.value)}
        />
      ),
      next: today.trim() ? "Next" : "Skip",
      canNext: true,
    },
    {
      question: "Anything else?",
      field: (
        <textarea
          className="ww-feedback__textarea ww-survey__textarea"
          aria-label="Anything else?"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      ),
      next: text.trim() ? "Next" : "Skip",
      canNext: true,
    },
    {
      question: "Where should we send your tip?",
      field: (
        <>
          <input
            className="ww-endpoints__input"
            aria-label="Send my tip to"
            placeholder="@yourtag"
            value={tipTag}
            onChange={(e) => setTipTag(e.target.value)}
          />
          <div className="ww-survey__followup">
            <span className="ww-survey__followup-title">
              <Icon name="gift" size={16} />
              Up for a longer chat? Earn $50–$100.
            </span>
            <span className="ww-survey__followup-body">
              Leave your Telegram or Signal if you're open to us reaching out for more detailed
              product feedback. That makes you eligible for a bigger tip of $50–$100.
            </span>
            <div className="ww-feedback__rate" role="group" aria-label="Contact me on">
              {CHANNELS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="zkm-btn-reset ww-feedback__rate-btn"
                  data-active={channel === c.id || undefined}
                  aria-pressed={channel === c.id}
                  onClick={() => setChannel(channel === c.id ? undefined : c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>
            {channel && (
              <input
                className="ww-endpoints__input"
                aria-label={`Your ${channel === "telegram" ? "Telegram" : "Signal"} username`}
                placeholder={channel === "telegram" ? "@username" : "Signal username"}
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
              />
            )}
          </div>
        </>
      ),
      next: "Send answers",
      canNext: !channel || !!handle.trim(),
    },
  ]
  const current = steps[step]
  const last = step === steps.length - 1

  return (
    <Sheet
      title="Help shape zk.money"
      wide
      onBack={step > 0 && status !== "sent" ? () => setStep(step - 1) : undefined}
      onClose={onClose}
    >
      {status === "sent" ? (
        <Thanks onClose={onClose}>
          Thank you!
          {tipTag.trim() && " We'll send your tip soon."}
          {channel && ` We'll reach out on ${channel === "telegram" ? "Telegram" : "Signal"}.`}
        </Thanks>
      ) : (
        <>
          {step === 0 && (
            <p className="ww-survey__intro">
              A few quick questions. Finish them and we'll send a tip to your zk.money tag.
            </p>
          )}
          <div className="ww-feedback__body">
            <div className="ww-survey__stepper">
              <div className="ww-survey__segments" aria-hidden>
                {steps.map((_, i) => (
                  <span key={i} data-done={i <= step || undefined} />
                ))}
              </div>
              <span className="ww-survey__count">
                Question {step + 1} of {steps.length}
              </span>
            </div>
            <div key={step} className="ww-survey__step">
              <h3 className="ww-survey__question">{current.question}</h3>
              {current.field}
            </div>
          </div>
          {last && status === "failed" && <SendFailed />}
          <PrimaryGradientButton
            title={current.next}
            isLoading={last && status === "sending"}
            isDisabled={!current.canNext}
            onClick={last ? submit : () => setStep(step + 1)}
          />
        </>
      )}
    </Sheet>
  )
}

export function BugReportModal({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("")
  const { status, submit } = useSubmit(() => sendFeedback({ kind: "bug", text }))

  return (
    <Sheet title="Report a bug" onClose={onClose}>
      {status === "sent" ? (
        <Thanks onClose={onClose} />
      ) : (
        <>
          <div className="ww-feedback__body">
            <Field label="Describe the bug">
              <textarea
                className="ww-feedback__textarea"
                placeholder="Describe the bug in as much detail as you can: what you were doing, what you expected, and what happened instead."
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
          </div>
          {status === "failed" && <SendFailed />}
          <PrimaryGradientButton
            title="Submit"
            isLoading={status === "sending"}
            isDisabled={!text.trim()}
            onClick={submit}
          />
        </>
      )}
    </Sheet>
  )
}
