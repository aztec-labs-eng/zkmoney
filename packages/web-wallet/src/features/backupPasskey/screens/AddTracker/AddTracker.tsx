import { InfoBox, StepTracker, type SheetAction, type TrackerStep } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { usdFromCents } from "../../../../ui/format"
import { addCost } from "@obsidion/wallet-features/backupPasskey/backupCost"
import {
  failureLine,
  type BackupFailure,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import { relandingCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  BackupActions,
  BackupProgress,
  BackupSaved,
  Tracked,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/AddTracker/AddTracker.copy"
import styles from "./AddTracker.module.css"

const MINUTE = 60_000

/** Whole minutes, rounded up the way the time left is, so it never reads past its bound. */
export const minutes = (ms: number) => Math.ceil(ms / MINUTE)

/** "Step N of 4", N the tracker's current row: every sheet of the add counts its step here. */
export const stepCounter = ({ step }: Pick<BackupProgress, "step">) => fmt(copy.progress, { step })

/** The add's four rows by name, the same on every sheet; each says when it is under way or done. */
export const rowLabels = ({ step }: Pick<BackupProgress, "step">) =>
  [
    copy.saved,
    step > 2 ? copy.approvedAndPaid : copy.pay,
    step > 3 ? copy.confirmed : step === 3 ? copy.waiting : copy.wait,
    step === 4 ? copy.moving : copy.move,
  ] as const

/** The passkey that approves, by the key list's name for it. */
export const approverOf = ({ approver }: Pick<Tracked, "approver">) => approver ?? copy.yourPasskey

/**
 * The current step's line. A warning or error is announced as `say`, else as the line itself, so
 * a line that changes every minute can say what holds the step once.
 */
export type StepLine = Pick<TrackerStep, "detail" | "tone" | "failed"> & { say?: string }

/** A closed prompt names the step to retry; other failures say what stopped it. */
export const failedLine = (failure: BackupFailure): StepLine => ({
  detail: failure.kind === "declined" ? copy.closed : failureLine(failure),
  tone: "warning",
  failed: true,
})

const RELANDING: StepLine = { detail: relandingCopy.line, tone: "warning" }

/** C6's line: how long ago the chain was last read for the add. */
export function delayedLine({ checkedAgoMs }: Pick<Tracked, "checkedAgoMs">): StepLine {
  const detail =
    checkedAgoMs === undefined
      ? copy.delayed
      : checkedAgoMs < MINUTE
      ? copy.checkedNow
      : fmt(copy.checkedAgo, { minutes: Math.floor(checkedAgoMs / MINUTE) })
  return { detail, tone: "warning", say: copy.delayed }
}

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

/** Where the backup is saved, as the tracker's first row and the sign sheet say it. */
export const savedLine = (saved?: BackupSaved) =>
  !saved
    ? undefined
    : "securityKey" in saved
    ? copy.savedOnKey
    : fmt(copy.savedIn, { manager: saved.manager })

/**
 * The add's four steps, the last one automatic where the pay's approval covers the move. The current one shows the attempt's failure, else `prompt`, else the
 * sweep re-landing while it does, else `line`. A failure or prompt keeps the step's line, and the
 * re-landing shows as a note below.
 */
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
  const { step, relanding, automatic } = screen.progress
  const [saved, pay, confirm, move] = rowLabels(screen.progress)
  const kept = screen.failure ? failedLine(screen.failure) : prompt
  const shown = kept ?? (relanding ? RELANDING : line)
  // Any action in flight, such as a retry, turns a failed step's ring again.
  const retrying = screen.busy || screen.checking
  const at = (n: number): Omit<TrackerStep, "label"> =>
    n === step
      ? {
          state: "current",
          detail: shown?.detail,
          tone: shown?.tone,
          failed: shown?.failed && !retrying,
        }
      : { state: "todo" }
  const steps: TrackerStep[] = [
    { label: saved, detail: savedLine(screen.savedIn), state: "done" },
    step > 2
      ? {
          label: pay,
          // What left the balance, as the pay button named it.
          detail: screen.paid === undefined ? undefined : usdFromCents(addCost(screen.paid).total),
          state: "done",
        }
      : { label: pay, ...at(2) },
    step > 3
      ? { label: confirm, detail: copy.confirmedDetail, state: "done" }
      : { label: confirm, ...at(3) },
    { label: move, ...(automatic && { detail: copy.automatic }), ...at(4) },
  ]
  return (
    <>
      <StepTracker label={copy.label} progress={stepCounter(screen.progress)} steps={steps} />
      {shown?.tone && shown.tone !== "progress" && (
        <p className={styles.announce} role="alert">
          {shown.say ?? shown.detail}
        </p>
      )}
      {relanding && kept && <InfoBox title={relandingCopy.title}>{relandingCopy.line}</InfoBox>}
    </>
  )
}
