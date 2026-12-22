import { GlassRowCard, StatusBadge } from "@obsidion/web-ds"
import copy from "./BugReportRow.copy"
import styles from "./BugReportRow.module.css"

export function BugReportRow({
  text,
  line,
  fixed,
}: {
  text: string
  line: string
  fixed: boolean
}) {
  return (
    <GlassRowCard padding={16} className={styles.card}>
      <div className={styles.row}>
        <span className={styles.body}>
          <span className={styles.text}>{text}</span>
          <span className={fixed ? styles.fixedLine : styles.line}>{line}</span>
        </span>
        <StatusBadge
          label={fixed ? copy.fixed : copy.reported}
          badgeStyle={fixed ? "paid" : "cancelled"}
        />
      </div>
    </GlassRowCard>
  )
}
