import { useState } from "react"
import { NudgeCard } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { PasskeysSheet } from "../../../ui/PasskeysSheet/PasskeysSheet"
import { Opened } from "../../../ui/useScreenFlow"
import { AccountHistorySheet } from "../AccountHistorySheet/AccountHistorySheet"
import { reportNudgeExit, reportNudgeShown } from "../backupFunnel"
import type { HomeNudge } from "../backupScreen"
import { minutes } from "../screens/AddTracker/AddTracker"
import { useHomeNudge } from "../useBackupNudge"
import copy from "./BackupNudge.copy"
import styles from "./BackupNudge.module.css"

const actionLabel = ({ kind }: HomeNudge) => {
  switch (kind) {
    case "finish":
      return copy.finish.approve
    case "resume":
      return copy.resume.continue
    case "adding":
      return copy.adding.view
    case "moveFunds":
      return copy.moveFunds.continue
  }
}

/** The network's card says the sheet's time left once read, or that the add is late. */
function bodyOf(nudge: HomeNudge) {
  if (nudge.kind !== "adding") return copy[nudge.kind].body
  if (nudge.delayed) return copy.adding.delayed
  if (nudge.leftMs === undefined) return copy.adding.body
  return nudge.leftMs > 0
    ? fmt(copy.adding.left, { minutes: minutes(nudge.leftMs) })
    : copy.adding.almost
}

/**
 * Home's card: go on with a saved add at its step, or with a move from the earlier address. The
 * move opens Account history; an add opens the Passkeys sheet, which shows the add's current step.
 * A step under way can't be put off.
 */
export function BackupNudge() {
  const nudge = useHomeNudge()
  const [sheet, setSheet] = useState<"passkeys" | "history">()
  return (
    <>
      {nudge && (
        <div className={styles.card} data-testid="backup-nudge" data-kind={nudge.kind}>
          <Opened key={nudge.kind} fire={() => reportNudgeShown(nudge)} />
          {/* Announces a step change, not the network card's minute countdown. */}
          <span className={styles.announce} aria-live="polite">
            {copy[nudge.kind].title}
          </span>
          <NudgeCard
            title={copy[nudge.kind].title}
            body={bodyOf(nudge)}
            action={{
              label: actionLabel(nudge),
              onClick: () => {
                reportNudgeExit(nudge)
                setSheet(nudge.kind === "moveFunds" ? "history" : "passkeys")
              },
            }}
          />
        </div>
      )}
      {/* Stays open once the add it starts saves its record and the card turns to its step. */}
      {sheet === "passkeys" && (
        <PasskeysSheet from="home_card" onClose={() => setSheet(undefined)} />
      )}
      {sheet === "history" && <AccountHistorySheet onClose={() => setSheet(undefined)} />}
    </>
  )
}
