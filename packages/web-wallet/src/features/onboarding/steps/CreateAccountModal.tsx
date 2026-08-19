import { Icon, IconCircle, NumberedStepRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { OnboardingModal, OnboardingSpinnerBody } from "../OnboardingModal"

/** WebAuthn present at all — absent on old or locked-down browsers. */
export const passkeysSupported = () =>
  typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined"

/**
 * Create Account modal (ULT-667): passkey explainer + "Create account", with
 * the "Creating account with passkey..." spinner (and its backup banner) as
 * the busy variant. Errors render inline so the ceremony can be retried.
 */
export function CreateAccountModal({
  handle,
  busy,
  error,
  onCreate,
  onReuse,
  onCancel,
  onClose,
}: {
  handle: string
  busy: boolean
  error?: string
  onCreate: () => void
  /** Continue signup with a passkey that already exists on this device. */
  onReuse: () => void
  /** Stops watching the in-flight ceremony and returns to the idle modal. */
  onCancel: () => void
  onClose: () => void
}) {
  if (busy) {
    return (
      <OnboardingModal
        narrow
        banner="Your account is automatically backed up, so you don't need to write anything down or remember extra details."
      >
        <OnboardingSpinnerBody label="Creating account with passkey..." onCancel={onCancel} />
      </OnboardingModal>
    )
  }
  const supported = passkeysSupported()
  return (
    <OnboardingModal onClose={onClose}>
      <div className="ww-invite-modal-head">
        <IconCircle name="fingerprint" size={56} glyphSize={26} />
        <h2 className="ww-invite-modal-title">Welcome @{handle}</h2>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 16, margin: "20px 0 24px" }}>
        <NumberedStepRow icon="key">Create your account with passkeys.</NumberedStepRow>
        <NumberedStepRow icon="lock-shield">
          Your account is backed up automatically. Nothing to write down or remember.
        </NumberedStepRow>
        <NumberedStepRow icon="at">
          Then claim '{handle}.zk.money' as your zk.money payments @tag.
        </NumberedStepRow>
      </div>
      {!supported && (
        <p className="ww-invite-modal-error" role="alert">
          <Icon name="alert-triangle" size={14} color="var(--accent-pink)" /> This browser doesn't
          support passkeys. Use a recent version of Chrome, Safari, Edge or Firefox to create your
          account.
        </p>
      )}
      {error && (
        <p className="ww-invite-modal-error" role="alert">
          {error}
        </p>
      )}
      <PrimaryGradientButton title="Create account" isDisabled={!supported} onClick={onCreate} />
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-invite-cancel"
        style={{ alignSelf: "center", width: "100%" }}
        disabled={!supported}
        onClick={onReuse}
      >
        I already have a passkey on this device
      </button>
    </OnboardingModal>
  )
}
