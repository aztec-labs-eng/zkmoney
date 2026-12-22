import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import styles from "./StageNote.module.css"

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
          <span>
            <span className={styles.dot} />
          </span>
        </span>
      )}
      {children}
    </p>
  )
}
