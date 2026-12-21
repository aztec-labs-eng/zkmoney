import { Icon, TextLink } from "@obsidion/web-ds"
import wrappedStyles from "../../wrapped/WrappedPill/WrappedPill.module.css"
import copy from "./EthNoticePill.copy"
import styles from "./EthNoticePill.module.css"

/**
 * The pill that says ETH is in Investments (Paper Pd7), in the Accounts place the 2026 Wrapped
 * pill holds until it ends. It wears the Wrapped pill's capsule so the two read as one slot. A
 * press anywhere but Dismiss opens Investments.
 */
export function EthNoticePill({
  phone,
  onView,
  onDismiss,
}: {
  phone: boolean
  onView: () => void
  onDismiss: () => void
}) {
  return (
    <div
      className={["zkm-on-brand", wrappedStyles.pill, phone && wrappedStyles.phone]
        .filter(Boolean)
        .join(" ")}
      data-testid="eth-notice-pill"
    >
      <span className={styles.mark} aria-hidden>
        <Icon name="eth-line" size={18} />
      </span>
      <span className={wrappedStyles.title}>{copy.title}</span>
      <TextLink className={wrappedStyles.watch} onClick={onView} testId="eth-notice-view">
        {copy.view}
      </TextLink>
      <button
        type="button"
        className={`zkm-btn-reset ${wrappedStyles.dismiss}`}
        aria-label={copy.dismiss}
        onClick={(e) => {
          e.stopPropagation()
          onDismiss()
        }}
      >
        <Icon name="x" size={16} />
      </button>
    </div>
  )
}
