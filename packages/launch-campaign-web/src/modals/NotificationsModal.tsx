import { useState } from "react"
import { Icon } from "@obsidion/web-ds"
import { Modal } from "../components/Modal"
import { NOTIFICATIONS } from "../copy"

export interface NotificationsModalProps {
  pushEnabled: boolean
  /** The address already on file, if the user has added one. */
  email: string | null
  onEnablePush: () => void
  onAddEmail: (email: string) => void
  onClose: () => void
}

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
  }

  return (
    <Modal title={NOTIFICATIONS.title} onClose={onClose} width={340}>
      <div className="lc-notify">
        <span className="lc-notify__art" aria-hidden="true">
          <Icon name="at" size={38} color="#fff" strokeWidth={2.2} />
        </span>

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

          <div>
            <div className="lc-notify__row">
              <Icon name="mail-line" size={14} />
              <span className="lc-notify__row-label lc-notify__row-label--fixed">
                {NOTIFICATIONS.emailLabel}
              </span>
              {savedEmail ? (
                <span className="lc-notify__row-value">{savedEmail}</span>
              ) : (
                <input
                  className="lc-notify__row-input"
                  type="email"
                  inputMode="email"
                  aria-label={NOTIFICATIONS.emailLabel}
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value)
                    setError(null)
                  }}
                  onKeyDown={(event) => event.key === "Enter" && submitEmail()}
                />
              )}
              {savedEmail ? (
                <Icon name="check" size={13} color="var(--accent-green)" />
              ) : (
                <button type="button" className="lc-notify__row-cta" onClick={submitEmail}>
                  {NOTIFICATIONS.emailCta}
                </button>
              )}
            </div>
            {error && <p className="lc-notify__error">{error}</p>}
          </div>
        </div>
        <button type="button" className="lc-link" onClick={onClose}>
          {NOTIFICATIONS.skip} <Icon name="arrow-right" size={10} />
        </button>
      </div>
    </Modal>
  )
}
