import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import styles from "./StageNote.module.css"

/**
 * A note under a stage. With a tone it is a banner: yellow with a warning sign, or grey with a
 * blinking dot: bold with a yellow dot while waiting on the user, plain with a green dot while
 * waiting on a chain.
 */
export type StageNoteTone = "warning" | "wait" | "pending"

export function StageNote({
  tone,
  className,
  children,
}: {
  tone?: StageNoteTone
  className?: string
  children: ReactNode
}) {
  return (
    <p className={[styles.note, className].filter(Boolean).join(" ")} data-tone={tone}>
      {tone && (
        <span className={styles.mark}>
          <Icon name="alert-triangle" size={22} />
          {/* The blink animates the dot; the slot's span fades it. */}
          <span>
            <span className={styles.dot} />
          </span>
        </span>
      )}
      {children}
    </p>
  )
}
