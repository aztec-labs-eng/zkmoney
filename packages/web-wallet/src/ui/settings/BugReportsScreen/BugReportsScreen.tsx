import type { BugReport } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { GlassCircleButton, GradientText, Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { BugReportRow } from "../../parts/BugReportRow/BugReportRow"
import { useBack } from "../../parts/hooks"
import copy from "./BugReportsScreen.copy"
import styles from "./BugReportsScreen.module.css"

/** "today", or the month and day `ms` fell on. */
function day(ms: number, now: number): string {
  const date = new Date(ms)
  return date.toDateString() === new Date(now).toDateString()
    ? copy.today
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

/** The line under a report: when it was fixed, or else when it was sent. */
function reportLine(report: BugReport, now: number): string {
  return report.fixedAt === undefined
    ? fmt(copy.sent, { day: day(report.sentAt, now) })
    : fmt(copy.fixed, { day: day(report.fixedAt, now) })
}

/** The bug reports this device sent, newest first, each with whether the team fixed it. */
export function BugReportsScreen() {
  const { bugReports, page } = useSession()
  const back = useBack("/settings")
  const reports = useStore(bugReports.list).records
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
        <div className={styles.list}>
          {reports.map((report) => (
            <BugReportRow
              key={report.id}
              text={report.text}
              line={reportLine(report, now)}
              fixed={report.fixedAt !== undefined}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
