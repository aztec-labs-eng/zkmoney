import { InfoBox, StepTracker, type SheetAction } from "@obsidion/web-ds"
import { relandingCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  BackupActions,
  Tracked,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/AddTracker/AddTracker.copy"
import { stepCounter } from "@obsidion/wallet-features/backupPasskey/screens/AddTracker/trackerSteps"
import {
  trackerSteps,
  type StepLine,
} from "@obsidion/wallet-features/flows/backupPasskey/addTracker"
import styles from "./AddTracker.module.css"

export const approverOf = ({ approver }: Pick<Tracked, "approver">) => approver ?? copy.yourPasskey

export const closeAction = (
  actions: BackupActions,
  style?: "plain",
): (SheetAction & { style?: "plain" }) | undefined =>
  actions.close && {
    label: copy.close,
    onClick: actions.close,
    testId: "backup-close",
    ...(style && { style }),
  }

export const retryAction = (screen: Tracked, actions: BackupActions): SheetAction => ({
  label: copy.tryAgain,
  onClick: actions.check,
  loading: screen.checking,
  testId: "backup-watch-retry",
})

export function AddTracker({
  screen,
  line,
  prompt,
}: {
  screen: Tracked
  line?: StepLine
  prompt?: StepLine
}) {
  const { rows, announce, relandingNote } = trackerSteps(screen, line, prompt)
  return (
    <>
      <StepTracker label={copy.label} progress={stepCounter(screen.progress)} steps={rows} />
      {announce !== undefined && (
        <p className={styles.announce} role="alert">
          {announce}
        </p>
      )}
      {relandingNote && <InfoBox title={relandingCopy.title}>{relandingCopy.line}</InfoBox>}
    </>
  )
}
