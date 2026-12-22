import { Icon, Spinner } from "@obsidion/web-ds"
import styles from "./TagFieldStatus.module.css"

export function TagFieldStatus({ checking, ok }: { checking: boolean; ok: boolean }) {
  if (checking)
    return (
      <span className={styles.status}>
        <Spinner size={16} />
      </span>
    )
  if (!ok) return null
  return (
    <span className={styles.status} data-testid="handle-valid-check">
      <Icon name="check-circle" size={16} color="var(--accent-green)" />
    </span>
  )
}
