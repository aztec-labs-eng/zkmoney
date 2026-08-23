import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { OnboardingModal, OnboardingSpinnerBody } from "../OnboardingModal"

/** WebAuthn present at all — absent on old or locked-down browsers. */
export const passkeysSupported = () =>
  typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined"

/**
 * Create Account modal (ULT-667): passkey explainer + "Create account", plus an
 * "Enter with your passkey" lead for returning users who already made the shared
 * campaign passkey (same RP, so it re-derives the same account). `lead="enter"` flips
 * the two for a campaign hand-off, where the passkey is known to exist. The busy variant
 * covers the whole burst — passkey ceremony, then the chained claim — swapping only
 * the spinner label; `mode` keeps that label honest between create and enter. Errors
 * render inline so the ceremony can be retried; a failed claim leaves this modal for
 * ClaimTagModal.
 */
export function CreateAccountModal({
  handle,
  busy,
  busyPhase = "passkey",
  mode = "create",
  lead = "create",
  error,
  onCreate,
  onEnterPasskey,
  onCancel,
  onClose,
}: {
  handle: string
  busy: boolean
  /** Passkey ceremony vs. the auto-started tag claim. */
  busyPhase?: "passkey" | "claim"
  /** Which action is running — sets the passkey-phase spinner label. */
  mode?: "create" | "enter"
  /** Which action is primary; "enter" needs `onEnterPasskey`. */
  lead?: "create" | "enter"
  error?: string
  onCreate: () => void
  /** Returning user: reuse the existing shared passkey instead of minting one. Omitted hides the lead. */
  onEnterPasskey?: () => void
  /** Stops watching the in-flight ceremony/claim and returns to the idle modal. */
  onCancel: () => void
  onClose: () => void
}) {
  if (busy) {
    const claiming = busyPhase === "claim"
    const passkeyLabel =
      mode === "enter" ? "Confirming with your passkey..." : "Creating account with passkey..."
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
          label={
            claiming ? "Reserving your tag and preparing your deposit address..." : passkeyLabel
          }
          cancelLabel={mode === "enter" ? "Cancel sign-in" : "Cancel sign-up"}
          onCancel={onCancel}
        />
      </OnboardingModal>
    )
  }
  const supported = passkeysSupported()
  const enterLeads = lead === "enter" && onEnterPasskey !== undefined
  const linkStyle = { display: "block", width: "fit-content", margin: "16px auto 0", fontSize: 14 }
  return (
    <OnboardingModal onClose={onClose} className="ww-modal--create">
      <div className="ww-invite-modal-head">
        <span className="ww-invite-modal-badge">
          <Icon name="user-follow" size={28} color="#fff" />
        </span>
        <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">
          {enterLeads ? "Welcome back" : "Welcome"} <br />@{handle}
        </h2>
      </div>
      <ul className="ww-invite-facts">
        {enterLeads ? (
          <>
            <li>
              <Icon name="key" size={20} />
              Enter with the passkey you made on zk.money.
            </li>
            <li>
              <Icon name="at" size={20} />
              Then deposit to register '{handle}.zk.money' as your payments @tag.
            </li>
          </>
        ) : (
          <>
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
          </>
        )}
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
      {enterLeads ? (
        <>
          <PrimaryGradientButton
            title="Enter with your passkey"
            isDisabled={!supported}
            onClick={onEnterPasskey}
          />
          <button
            type="button"
            className="zkm-btn-reset ww-invite__link"
            style={linkStyle}
            onClick={onCreate}
            disabled={!supported}
          >
            Create a new account
          </button>
        </>
      ) : (
        <>
          <PrimaryGradientButton
            title="Create account"
            isDisabled={!supported}
            onClick={onCreate}
          />
          {onEnterPasskey && (
            <button
              type="button"
              className="zkm-btn-reset ww-invite__link"
              style={linkStyle}
              onClick={onEnterPasskey}
              disabled={!supported}
            >
              Enter with your passkey
            </button>
          )}
        </>
      )}
    </OnboardingModal>
  )
}
