import { useState } from "react"
import { Icon, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { Modal, ModalBack } from "../components/Modal"
import { NOTIFICATIONS } from "../copy"

export interface NotificationsModalProps {
  pushEnabled: boolean
  /** The address already on file, if the user has added one. */
  email: string | null
  onEnablePush: () => void
  onAddEmail: (email: string) => void
  onClose: () => void
}

type Step = "choose" | "email" | "added"

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * How the user wants to be told they are off the waitlist. Opens automatically the first time
 * they reach Queue Actions, and on demand from the footer link after that.
 */
export function NotificationsModal({
  pushEnabled,
  email: savedEmail,
  onEnablePush,
  onAddEmail,
  onClose,
}: NotificationsModalProps) {
  const [step, setStep] = useState<Step>("choose")
  const [email, setEmail] = useState(savedEmail ?? "")
  const [error, setError] = useState<string | null>(null)

  const enablePush = async () => {
    if (!("Notification" in window)) return
    try {
      // The native browser prompt, not a custom one. Denying resolves rather than throwing, so
      // only a granted permission counts as enabled — otherwise the row would claim a channel
      // that cannot deliver.
      if ((await Notification.requestPermission()) === "granted") onEnablePush()
    } catch {
      // Blocked by policy. The email path stays available either way.
    }
  }

  const submitEmail = () => {
    const value = email.trim()
    if (!value) return setError(NOTIFICATIONS.emailErrorMissing)
    if (!EMAIL_PATTERN.test(value)) return setError(NOTIFICATIONS.emailErrorInvalid)
    setError(null)
    onAddEmail(value)
    setStep("added")
  }

  return (
    <Modal title={NOTIFICATIONS.title} onClose={onClose} width={340}>
      <div className="lc-notify">
        <span className="lc-notify__art" aria-hidden="true">
          <Icon name="at" size={38} color="#fff" strokeWidth={2.2} />
        </span>

        {step === "choose" && (
          <>
            <h2 className="lc-notify__title">{NOTIFICATIONS.title}</h2>
            <div className="lc-notify__rows">
              <div className="lc-notify__row">
                <Icon name="bell" size={14} />
                <span className="lc-notify__row-label">{NOTIFICATIONS.pushLabel}</span>
                <button
                  type="button"
                  className="lc-notify__row-cta"
                  onClick={enablePush}
                  disabled={pushEnabled}
                >
                  {pushEnabled ? NOTIFICATIONS.pushEnabled : NOTIFICATIONS.pushCta}
                </button>
              </div>
              <div className="lc-notify__row">
                <Icon name="mail-line" size={14} />
                <span className="lc-notify__row-label">
                  {savedEmail ?? NOTIFICATIONS.emailLabel}
                </span>
                <button
                  type="button"
                  className="lc-notify__row-cta"
                  onClick={() => setStep("email")}
                >
                  {savedEmail ? NOTIFICATIONS.emailChange : NOTIFICATIONS.emailCta}
                </button>
              </div>
            </div>
            <button type="button" className="lc-link" onClick={onClose}>
              {NOTIFICATIONS.skip} <Icon name="arrow-right" size={10} />
            </button>
          </>
        )}

        {step === "email" && (
          <>
            <div className="lc-notify__heading">
              <ModalBack
                onClick={() => {
                  setError(null)
                  setStep("choose")
                }}
              />
              <h2 className="lc-notify__title">{NOTIFICATIONS.emailTitle}</h2>
            </div>
            <TextField
              className="lc-emailfield"
              label={NOTIFICATIONS.emailFieldLabel}
              placeholder={NOTIFICATIONS.emailPlaceholder}
              type="email"
              inputMode="email"
              value={email}
              error={error ?? undefined}
              onChange={(value) => {
                setEmail(value)
                setError(null)
              }}
              onSubmit={submitEmail}
              trailing={
                email && (
                  <button
                    type="button"
                    className="lc-emailfield__clear"
                    onClick={() => {
                      setEmail("")
                      setError(null)
                    }}
                    aria-label="Clear email"
                  >
                    <Icon name="x" size={9} />
                  </button>
                )
              }
            />
            <PrimaryGradientButton title={NOTIFICATIONS.emailCtaSubmit} onClick={submitEmail} />
          </>
        )}

        {step === "added" && (
          <>
            <h2 className="lc-notify__title">{NOTIFICATIONS.successTitle}</h2>
            <p className="lc-notify__body">{NOTIFICATIONS.successBody}</p>
            <button type="button" className="lc-pillbutton" onClick={onClose}>
              {NOTIFICATIONS.successCta} <Icon name="arrow-right" size={10} />
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}
