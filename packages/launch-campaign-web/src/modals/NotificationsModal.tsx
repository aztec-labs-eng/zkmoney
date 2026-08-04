import { useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { Modal, ModalBack } from "../components/Modal"
import { NOTIFICATIONS } from "../copy"

export interface NotificationsModalProps {
  pushEnabled: boolean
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
  onEnablePush,
  onAddEmail,
  onClose,
}: NotificationsModalProps) {
  const [step, setStep] = useState<Step>("choose")
  const [email, setEmail] = useState("")
  const [error, setError] = useState<string | null>(null)

  const enablePush = async () => {
    try {
      // The native browser prompt, not a custom one. Permission may already be settled.
      if ("Notification" in window) await Notification.requestPermission()
    } catch {
      // Unsupported or blocked by policy. The email path stays available either way.
    }
    onEnablePush()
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
                <span className="lc-notify__row-label">{NOTIFICATIONS.emailLabel}</span>
                <button
                  type="button"
                  className="lc-notify__row-cta"
                  onClick={() => setStep("email")}
                >
                  {NOTIFICATIONS.emailCta}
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
            <div className={`lc-emailfield${error ? " lc-emailfield--error" : ""}`}>
              <label className="lc-emailfield__label" htmlFor="lc-email-input">
                {NOTIFICATIONS.emailFieldLabel}
              </label>
              <div className="lc-emailfield__box">
                <input
                  id="lc-email-input"
                  className="lc-emailfield__input"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  placeholder={NOTIFICATIONS.emailPlaceholder}
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value)
                    setError(null)
                  }}
                  onKeyDown={(event) => event.key === "Enter" && submitEmail()}
                />
                {email && (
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
                )}
              </div>
              {error && <p className="lc-emailfield__error">{error}</p>}
            </div>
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
