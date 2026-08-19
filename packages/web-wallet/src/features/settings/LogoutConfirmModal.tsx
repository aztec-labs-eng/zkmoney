import { DestructiveActionButton, Icon, PrimaryGradientButton } from "@obsidion/web-ds"

/**
 * Destructive-confirm pattern (red icon, question, one consequence line, single red confirm)
 * shared with the transaction-cancel sheets. Logout is local-only: the passkey and the on-chain
 * claim survive, so the account recovers on the next visit.
 */
export function LogoutConfirmModal(props: { onConfirm: () => void; onClose: () => void }) {
  return (
    <div className="ww-modal-overlay" onClick={props.onClose}>
      <div
        className="ww-modal ww-logout-confirm"
        role="dialog"
        aria-label="Log out?"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="ww-logout-confirm__icon">
          <Icon name="alert-triangle" size={24} color="#FE708B" />
        </span>
        <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
          Log out?
        </span>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          You'll be signed out on this device — unlock again anytime with your passkey.
        </span>
        <div className="ww-logout-confirm__actions">
          <DestructiveActionButton title="Log out" icon="arrow-right" onClick={props.onConfirm} />
          <PrimaryGradientButton title="Cancel" buttonStyle="dark" onClick={props.onClose} />
        </div>
      </div>
    </div>
  )
}
