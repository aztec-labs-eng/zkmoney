import { useStore } from "@obsidion/front-core/react"
import { GlassCircleButton, GradientText, Icon } from "@obsidion/web-ds"
import { bugReportLine } from "@obsidion/wallet-features/settings/bugReports"
import copy from "@obsidion/wallet-features/settings/BugReportsScreen/BugReportsScreen.copy"
import { useSession } from "../../../session/session"
import { BugReportRow } from "../../parts/BugReportRow/BugReportRow"
import { useBack } from "../../parts/hooks"
import styles from "./BugReportsScreen.module.css"

/** The bug reports this device sent, newest first, each with whether the team fixed it. */
export function BugReportsScreen() {
  const { bugReports, page } = useSession()
  const back = useBack("/settings")
  const { records: reports, failed } = useStore(bugReports.list)
  const now = useStore(page.wallClock)

  return (
    <div className="ww-panel">
      <div className={styles.head}>
        <GlassCircleButton ariaLabel={copy.back} onClick={back}>
          <Icon
            name="chevron-right"
            size={16}
            color="var(--text-secondary)"
            style={{ transform: "rotate(180deg)" }}
          />
        </GlassCircleButton>
        <GradientText size={18} weight={600}>
          {copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        <p className={styles.intro}>{copy.intro}</p>
        {failed && <p className={styles.intro}>{copy.unread}</p>}
        <div className={styles.list}>
          {reports.map((report) => (
            <BugReportRow
              key={report.id}
              text={report.text}
              line={bugReportLine(report, now)}
              fixed={report.fixedAt !== undefined}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
