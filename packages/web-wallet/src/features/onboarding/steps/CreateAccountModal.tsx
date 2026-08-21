import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { OnboardingModal, OnboardingSpinnerBody } from "../OnboardingModal"

/** WebAuthn present at all — absent on old or locked-down browsers. */
export const passkeysSupported = () =>
  typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined"

/**
 * Create Account modal (ULT-667): passkey explainer + "Create account". The busy
 * variant covers the whole signup burst — passkey ceremony, then the chained
 * claim — swapping only the spinner label. Errors render inline so the
 * ceremony can be retried; a failed claim leaves this modal for ClaimTagModal.
 */
export function CreateAccountModal({
  handle,
  busy,
  busyPhase = "passkey",
  error,
  onCreate,
  onCancel,
  onClose,
}: {
  handle: string
  busy: boolean
  /** Passkey ceremony vs. the auto-started tag claim. */
  busyPhase?: "passkey" | "claim"
  error?: string
  onCreate: () => void
  /** Stops watching the in-flight ceremony/claim and returns to the idle modal. */
  onCancel: () => void
  onClose: () => void
}) {
  if (busy) {
    const claiming = busyPhase === "claim"
    return (
      <OnboardingModal
        className="ww-modal--create"
        banner={
          claiming
            ? `People pay to '${handle}.zk.money', instead of a complex 0x hex address.`
            : "Your account is automatically backed up, so you don't need to write anything down or remember extra details."
        }
      >
        <OnboardingSpinnerBody
          label={claiming ? "Claiming your tag..." : "Creating account with passkey..."}
          cancelLabel="Cancel sign-up"
          onCancel={onCancel}
        />
      </OnboardingModal>
    )
  }
  const supported = passkeysSupported()
  return (
    <OnboardingModal onClose={onClose} className="ww-modal--create">
      <div className="ww-invite-modal-head">
        <span className="ww-invite-modal-badge">
          <Icon name="user-follow" size={28} color="#fff" />
        </span>
        <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">
          Welcome <br />@{handle}
        </h2>
      </div>
      <ul className="ww-invite-facts">
        <li>
          <Icon name="key" size={20} />
          Create your account with passkeys.
        </li>
        <li>
          <Icon name="install" size={20} />
          Your account is backed up automatically. Nothing to write down or remember.
        </li>
        <li>
          <Icon name="at" size={20} />
          Then claim '{handle}.zk.money' as your zk.money payments @tag.
        </li>
      </ul>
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
    </OnboardingModal>
  )
}
