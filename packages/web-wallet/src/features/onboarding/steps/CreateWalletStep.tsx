import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { InviteNotice } from "./TagAvailabilityNotes"

/** The landing for a visitor with nothing here yet: the claim server draws their tag. */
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
      <h1 className="ww-invite__title" style={{ marginBottom: 28 }}>
        Your money, private by default
      </h1>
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
      {busy ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
      ) : (
        <PrimaryGradientButton
          title="I already have a wallet"
          buttonStyle="dark"
          onClick={onLogIn}
          testId="have-wallet"
          style={{ marginTop: 12 }}
        />
      )}
    </div>
  )
}
