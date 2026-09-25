import { useRef, useState } from "react"
import envelope from "../assets/envelope.webp"
import { GradientButton, GlassPill } from "../components/Chrome"
import { BackButton, Modal } from "../components/Modal"
import { saveContactEmail } from "../auth"
import { enableReminderEmails, fetchReminderContact } from "../reminders"
import { ReportErrorLink } from "../components/ReportError"
import { enableWebPush, isWebPushSupported, lastPushFailure } from "../push"
import { useApp } from "../state/app"
import { useInvalidateAdmission } from "../state/useAdmission"

type Step = "main" | "email" | "thanks"
type EmailError = null | "empty" | "invalid" | "failed" | "reminders"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * How to remind the user before their reservation ends (push or email); opened from Tag Reserved's
 * deadline pill, and once on the unsubscribe page's way back (`captureRemindersIntent`).
 */
export function NotificationsFlow() {
  const { closeFlow } = useApp()
  const [step, setStep] = useState<Step>("main")
  const [email, setEmail] = useState("")
  const [error, setError] = useState<EmailError>(null)
  const [pushState, setPushState] = useState<"idle" | "enabled" | "denied" | "retry">("idle")
  const [emailFailure, setEmailFailure] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  /** The contact email the account holds: submitting it unchanged only turns the reminders on. */
  const [savedEmail, setSavedEmail] = useState<string | null>(null)
  const contactAsked = useRef(false)
  const invalidateAdmission = useInvalidateAdmission()
  // No push row where push can never work (iOS browser tabs, legacy browsers): prompting there
  // auto-denies without user input, so email is the only option shown.
  const pushSupported = isWebPushSupported()

  // "Enabled" strictly means the backend holds the subscription (that is also what awards the
  // reward). A dismissed prompt returns to "Enable"; a chain failure after the permission was
  // granted shows "Try again"; only an explicit denial locks the button.
  const enablePush = async () => {
    const result = await enableWebPush()
    if (result === "enabled") {
      setPushState("enabled")
      void invalidateAdmission()
    } else if (result === "denied") setPushState("denied")
    else if (result === "unavailable") setPushState("retry")
    else setPushState("idle")
  }

  const openEmailStep = () => {
    setStep("email")
    if (contactAsked.current) return
    contactAsked.current = true
    void fetchReminderContact().then((saved) => {
      if (!saved) return
      setSavedEmail((known) => known ?? saved)
      setEmail((typed) => typed || saved)
    })
  }

  const submitEmail = async () => {
    if (saving) return
    const address = email.trim()
    if (!address) {
      setError("empty")
      return
    }
    if (!EMAIL_RE.test(address)) {
      setError("invalid")
      return
    }
    setSaving(true)
    let saved = address === savedEmail
    try {
      if (!saved) {
        await saveContactEmail(address)
        saved = true
        setSavedEmail(address)
      }
      // Adding an email from the reminder entry point is asking for the reservation reminders; the
      // backend sends the confirmation email. The success sheet waits for the opt-in itself.
      await enableReminderEmails()
      void invalidateAdmission()
      setStep("thanks")
    } catch (err) {
      setEmailFailure(err)
      setError(saved ? "reminders" : "failed")
    } finally {
      setSaving(false)
    }
  }

  if (step === "thanks") {
    return (
      <Modal className="lcw-sheet--result" onClose={closeFlow}>
        <div className="lcw-result">
          <img className="lcw-notif__art" src={envelope} alt="" />
          <h2>Thanks for adding your email!</h2>
          <p>We&rsquo;ll remind you before your reservation ends.</p>
          <GlassPill onClick={closeFlow}>
            Back to dashboard
            <span aria-hidden> →</span>
          </GlassPill>
        </div>
      </Modal>
    )
  }

  if (step === "email") {
    return (
      <Modal onClose={closeFlow}>
        <div className="lcw-notif">
          <img className="lcw-notif__art" src={envelope} alt="" />
          <div className="lcw-notif__email-title">
            <BackButton onClick={() => setStep("main")} disabled={saving} />
            <h2>Add your email</h2>
          </div>
          <div className="lcw-field">
            <p className="lcw-field__label">Email</p>
            <div className={"lcw-field__input" + (error ? " lcw-field__input--error" : "")}>
              <input
                className="lcw-field__raw"
                type="email"
                placeholder="you@email.com"
                autoFocus
                // A reminder address, never a credential: the per-manager opt-outs keep password
                // managers from overlaying an autofill icon on it (autoComplete alone is ignored).
                autoComplete="off"
                data-1p-ignore="true"
                data-lpignore="true"
                data-bwignore="true"
                data-protonpass-ignore="true"
                data-form-type="other"
                value={email}
                disabled={saving}
                onChange={(e) => {
                  setEmail(e.target.value)
                  setError(null)
                }}
                onKeyDown={(e) => e.key === "Enter" && void submitEmail()}
              />
            </div>
            {error === "empty" && <p className="lcw-field__error">Almost! Just need your email</p>}
            {error === "invalid" && (
              <p className="lcw-field__error">That email doesn&rsquo;t look right</p>
            )}
            {error === "reminders" && (
              <>
                <p className="lcw-field__error">
                  Your email is saved, but reminders didn&rsquo;t switch on. Try again.
                </p>
                <ReportErrorLink
                  context="campaign:queue"
                  title="Turning on reminder emails failed"
                  error={emailFailure ?? "enabling reminders failed"}
                />
              </>
            )}
            {error === "failed" && (
              <>
                <p className="lcw-field__error">We couldn&rsquo;t save your email. Try again.</p>
                <ReportErrorLink
                  context="campaign:queue"
                  title="Saving contact email failed"
                  error={emailFailure ?? "saving contact email failed"}
                />
              </>
            )}
          </div>
          <GradientButton onClick={() => void submitEmail()} disabled={saving}>
            Remind me by email
          </GradientButton>
        </div>
      </Modal>
    )
  }

  return (
    <Modal onClose={closeFlow}>
      <div className="lcw-notif">
        <img className="lcw-notif__art" src={envelope} alt="" />
        <h2 className="lcw-notif__title">How should we remind you before your reservation ends?</h2>
        {pushSupported && (
          <div className="lcw-notif__option">
            <span className="lcw-notif__option-icon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="#fdfdfd" aria-hidden>
                <path d="M20 17h2v2H2v-2h2v-7a8 8 0 1 1 16 0v7Zm-2 0v-7a6 6 0 1 0-12 0v7h12Zm-9 4h6v2H9v-2Z" />
              </svg>
            </span>
            <b>Push notifications</b>
            {/* "Enable" triggers the native browser push permission prompt. A denied permission
              cannot be re-prompted, so that state is a disabled "Blocked" (undesigned; minimal
              per ULT-560), leaving email as the alternative. */}
            <GlassPill
              className="lcw-notif__cta"
              onClick={() => void enablePush()}
              disabled={pushState === "enabled" || pushState === "denied"}
              title={
                pushState === "denied"
                  ? "Notifications are blocked in your browser settings"
                  : pushState === "retry"
                  ? "We couldn't finish enabling push notifications. Try again."
                  : undefined
              }
            >
              {pushState === "enabled"
                ? "✓ Enabled"
                : pushState === "denied"
                ? "Blocked"
                : pushState === "retry"
                ? "Try again"
                : "Enable"}
            </GlassPill>
          </div>
        )}
        {pushState === "retry" && (
          <ReportErrorLink
            context="campaign:push"
            title="Push subscription failed"
            error={lastPushFailure() ?? "push subscription failed"}
          />
        )}
        <div className="lcw-notif__option">
          <span className="lcw-notif__option-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="#fdfdfd" aria-hidden>
              <path d="M3 3h18a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm17 4.24-7.9 7.08L4 7.2V19h16V7.24ZM4.5 5l7.57 6.7L19.57 5H4.5Z" />
            </svg>
          </span>
          <b>Email</b>
          <GlassPill className="lcw-notif__cta" onClick={openEmailStep}>
            Add
          </GlassPill>
        </div>
        <button className="lcw-textlink" onClick={closeFlow}>
          I&rsquo;ll do this later
          <span aria-hidden> →</span>
        </button>
      </div>
    </Modal>
  )
}
