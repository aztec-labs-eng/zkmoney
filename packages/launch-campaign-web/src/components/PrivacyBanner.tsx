import { Icon } from "@obsidion/web-ds"
import { VERIFY_SHARED } from "../copy"

/** Dismissible reassurance banner above both verify flows. */
export function PrivacyBanner({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="lc-privacy">
      <Icon name="check-circle" size={13} color="var(--accent-green)" />
      <p className="lc-privacy__text">{VERIFY_SHARED.privacyBanner}</p>
      <button
        type="button"
        className="lc-privacy__close"
        onClick={onDismiss}
        aria-label="Dismiss privacy notice"
      >
        <Icon name="x" size={9} />
      </button>
    </div>
  )
}
