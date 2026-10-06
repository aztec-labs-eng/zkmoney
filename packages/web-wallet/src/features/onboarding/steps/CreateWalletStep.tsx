import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { InviteNotice } from "./TagAvailabilityNotes"

/**
 * The landing for a visitor with nothing here yet. One way in: the claim server draws a tag and
 * the terms sheet holds it; the user picks a name of their own from Home whenever they like.
 */
export function CreateWalletStep({
  busy,
  notice,
  onCreate,
  onLogIn,
  onCancel,
}: {
  busy: boolean
  /** The draw failed; renders under the button. */
  notice?: InviteNotice
  onCreate: () => void
  onLogIn: () => void
  /** Abandons the draw the busy state is waiting on. */
  onCancel: () => void
}) {
  return (
    <div className="ww-invite__content">
      <h1 className="ww-invite__title">Your private wallet</h1>
      <p className="ww-invite__subtitle">
        Funds in, funds out, nobody watching. You get a tag to be paid by, and can pick your own any
        time.
      </p>
      <PrimaryGradientButton
        title="Create wallet"
        isLoading={busy}
        onClick={onCreate}
        testId="create-wallet"
      />
      {notice?.kind === "error" && (
        <p className="ww-invite__error" role="alert">
          {notice.message}
        </p>
      )}
      {busy && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
      )}
      <p className="ww-invite__footer">
        Already have an account?{" "}
        <button type="button" className="zkm-btn-reset ww-invite__link" onClick={onLogIn}>
          Log in
        </button>
      </p>
    </div>
  )
}
