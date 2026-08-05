import { useState } from "react"
import { useApp } from "../state/AppContext"
import { api } from "../mocks"
import { notifications as copy } from "../copy"
import { BackButton, ModalShell } from "../components/Modal"
import envelope from "../assets/envelope.webp"
import bellLine from "../assets/icons/bell-line.svg"

type Step = "choice" | "email" | "done"

/** ULT-562 — auto-opens on first arrival at Queue Actions, reopenable via the footer link. */
export function NotificationsModal() {
  const app = useApp()
  const [step, setStep] = useState<Step>("choice")
  const [push, setPush] = useState<NotificationPermission | null>(null)
  const [email, setEmail] = useState("")
  const [emailError, setEmailError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const enablePush = async () => setPush(await api.enablePushNotifications())

  const submitEmail = async () => {
    const value = email.trim()
    if (!value) return setEmailError(copy.emailEmpty)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) return setEmailError(copy.emailInvalid)
    setEmailError(null)
    setSubmitting(true)
    try {
      await api.addNotificationEmail(value)
      setStep("done")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <ModalShell onClose={app.closeModal} className="lc-notif">
      <img className="lc-notif__envelope" src={envelope} alt="" />
      {step === "choice" && (
        <>
          <h2 className="lc-modal-title">{copy.title}</h2>
          <div className="lc-notif__rows">
            <div className="lc-notif__row">
              <span className="lc-notif__row-icon">
                <img src={bellLine} alt="" width={20} height={20} />
              </span>
              <span className="lc-notif__row-label">{copy.pushLabel}</span>
              <button type="button" className="lc-pill-btn" onClick={enablePush} disabled={push === "granted"}>
                {push === "granted" ? "✓ Enabled" : copy.pushCta}
              </button>
            </div>
            <div className="lc-notif__row">
              <span className="lc-notif__row-icon">✉</span>
              <span className="lc-notif__row-label">{copy.emailLabel}</span>
              <button type="button" className="lc-pill-btn" onClick={() => setStep("email")}>
                {copy.emailCta}
              </button>
            </div>
          </div>
          <button type="button" className="lc-link-btn" onClick={app.closeModal}>
            {copy.later} →
          </button>
        </>
      )}
      {step === "email" && (
        <>
          <div className="lc-notif__email-head">
            <BackButton onClick={() => setStep("choice")} />
            <h2 className="lc-modal-title">{copy.emailTitle}</h2>
          </div>
          <div className={`lc-field ${emailError ? "lc-field--error" : ""}`}>
            <label className="lc-field__label" htmlFor="lc-email">
              {copy.emailFieldLabel}
            </label>
            <div className="lc-field__box">
              <input
                id="lc-email"
                type="email"
                inputMode="email"
                placeholder={copy.emailPlaceholder}
                value={email}
                autoFocus
                onChange={(e) => {
                  setEmail(e.target.value)
                  setEmailError(null)
                }}
                onKeyDown={(e) => e.key === "Enter" && submitEmail()}
              />
              {email && emailError && (
                <button type="button" className="lc-field__clear" aria-label="Clear" onClick={() => setEmail("")}>
                  ×
                </button>
              )}
            </div>
            {emailError && <p className="lc-field__message lc-field__message--error">{emailError}</p>}
          </div>
          <button type="button" className="lc-cta lc-cta--gradient" onClick={submitEmail} disabled={submitting}>
            {copy.emailSubmit}
          </button>
        </>
      )}
      {step === "done" && (
        <>
          <h2 className="lc-modal-title">{copy.thanksTitle}</h2>
          <p className="lc-modal-body">{copy.thanksBody}</p>
          <button type="button" className="lc-glass-btn" onClick={app.closeModal}>
            {copy.backToDashboard} →
          </button>
        </>
      )}
    </ModalShell>
  )
}
