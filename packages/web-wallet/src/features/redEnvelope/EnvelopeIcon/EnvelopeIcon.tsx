/** A small red envelope with its gold seal: the game's mark on its rows and sheets. */
import styles from "./EnvelopeIcon.module.css"

export function EnvelopeIcon({ size = 40 }: { size?: number }) {
  return (
    <span className={styles.icon} style={{ width: size, height: size }} aria-hidden="true">
      <span className={styles.envelope}>
        <span className={styles.seal} />
      </span>
    </span>
  )
}
