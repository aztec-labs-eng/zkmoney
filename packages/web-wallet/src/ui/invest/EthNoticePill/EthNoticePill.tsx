import { Icon, TextLink } from "@obsidion/web-ds"
import copy from "./EthNoticePill.copy"
import styles from "./EthNoticePill.module.css"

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
      className={["zkm-on-brand", styles.pill, phone && styles.phone].filter(Boolean).join(" ")}
      data-testid="eth-notice-pill"
    >
      <span className={styles.mark} aria-hidden>
        <Icon name="eth-line" size={18} />
      </span>
      <span className={styles.title}>{copy.title}</span>
      <TextLink className={styles.view} onClick={onView} testId="eth-notice-view">
        {copy.view}
      </TextLink>
      <button
        type="button"
        className={`zkm-btn-reset ${styles.dismiss}`}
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
