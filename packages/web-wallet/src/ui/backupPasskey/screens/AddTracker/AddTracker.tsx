import { InfoBox, StepTracker, type SheetAction } from "@zkmoney/design-system"
import { relandingCopy } from "@zkmoney/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  BackupActions,
  Tracked,
} from "@zkmoney/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@zkmoney/wallet-features/backupPasskey/screens/AddTracker/AddTracker.copy"
import { stepCounter } from "@zkmoney/wallet-features/backupPasskey/screens/AddTracker/trackerSteps"
import {
  trackerSteps,
  type StepLine,
} from "@zkmoney/wallet-features/flows/backupPasskey/addTracker"
import styles from "./AddTracker.module.css"

/** The passkey that approves, by the key list's name for it. */
export const approverOf = ({ approver }: Pick<Tracked, "approver">) => approver ?? copy.yourPasskey

/** Closes the sheet, where the host can; the add goes on without it. */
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

/** Asks the driver about the attempt again, after its last read failed. */
export const retryAction = (screen: Tracked, actions: BackupActions): SheetAction => ({
  label: copy.tryAgain,
  onClick: actions.check,
  loading: screen.checking,
  testId: "backup-watch-retry",
})

/** The add's four steps as `trackerSteps` reads them, its announcement and its re-landing note. */
export function AddTracker({
  screen,
  line,
  prompt,
}: {
  screen: Tracked
  line?: StepLine
  /** What the step asks the user to do. */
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
