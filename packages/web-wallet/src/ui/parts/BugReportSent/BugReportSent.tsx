import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { BugReportRow } from "../BugReportRow/BugReportRow"
import copy from "./BugReportSent.copy"
import styles from "./BugReportSent.module.css"

export function BugReportSentMark() {
  return (
    <span className={styles.mark}>
      <Icon name="check" size={32} color="var(--accent-green)" strokeWidth={2.5} />
    </span>
  )
}

export function BugReportSent({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <>
      <div className={styles.body} role="status">
        <BugReportRow text={text} line={copy.sentToday} fixed={false} />
        <p className={styles.hint}>{copy.hint}</p>
      </div>
      <PrimaryGradientButton title={copy.close} onClick={onClose} />
    </>
  )
}
