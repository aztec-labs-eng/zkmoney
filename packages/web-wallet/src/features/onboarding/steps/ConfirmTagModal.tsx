import { useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { normalizeTag } from "@obsidion/front-core"
import { OnboardingCard } from "../OnboardingCard"

/**
 * Login / Confirm tag: the passkey resolved an account whose claim is only known by hash — on the
 * chain, or in a signup's reservation — so the user names it. "Show passkeys" re-opens the native
 * prompt for a different passkey.
 */
export function ConfirmTagModal({
  initialHandle = "",
  error,
  submitTitle = "Login",
  onConfirm,
  onShowPasskeys,
  onClose,
}: {
  initialHandle?: string
  error?: string
  submitTitle?: string
  onConfirm: (handle: string) => void
  onShowPasskeys: () => void
  onClose: () => void
}) {
  const [typed, setTyped] = useState(normalizeTag(initialHandle) ?? "")
  const valid = normalizeTag(typed) !== null
  return (
    <OnboardingCard onClose={onClose} className="ww-modal--create">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) onConfirm(typed)
        }}
      >
        <div className="ww-invite-modal-head">
          <span className="ww-invite-modal-badge">
            <Icon name="user-search" size={28} color="#fff" />
          </span>
          <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">
            Confirm by typing <br />
            your @tag
          </h2>
        </div>
        <label className="ww-invite-field">
          <span className="ww-invite-field__label">Your tag</span>
          <span className="ww-invite-field__input">
            <span>@</span>
            <input
              aria-label="Your tag"
              placeholder="tag"
              value={typed}
              autoFocus
              data-autofocus
              onChange={(e) => setTyped(e.target.value.replace(/^@/, "").toLowerCase())}
            />
            <span>.zk.money</span>
          </span>
        </label>
        {error && (
          <p className="ww-invite-modal-error" role="alert">
            {error}
          </p>
        )}
        <PrimaryGradientButton
          title={submitTitle}
          isDisabled={!valid}
          onClick={() => valid && onConfirm(typed)}
        />
        <p className="ww-invite-modal-foot">
          Can't find your account?{" "}
          <button type="button" className="zkm-btn-reset ww-invite__link" onClick={onShowPasskeys}>
            Show passkeys
          </button>
        </p>
      </form>
    </OnboardingCard>
  )
}
