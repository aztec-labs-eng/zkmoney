import { Icon, Spinner } from "@obsidion/web-ds"
import styles from "./TagFieldStatus.module.css"

/**
 * A tag field's availability icon: a spinner while the tag is checked, a green check once it can
 * be taken. It sits before ".zk.money", so the suffix never moves as the icon comes and goes.
 */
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
