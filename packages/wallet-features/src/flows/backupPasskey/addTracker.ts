import { fmt } from "../../fmt"
import { usdFromCents } from "../../format"
import { addCost } from "../../backupPasskey/backupCost"
import { relandingCopy } from "../../backupPasskey/backupPasskeyCopy"
import copy from "../../backupPasskey/screens/AddTracker/AddTracker.copy"
import { rowLabels } from "../../backupPasskey/screens/AddTracker/trackerSteps"
import { failureLine, type BackupFailure } from "./backupFailure"
import type { BackupSaved, Tracked } from "./backupScreen"

const MINUTE = 60_000

/** Whole minutes, rounded up the way the time left is, so it never reads past its bound. */
export const minutes = (ms: number) => Math.ceil(ms / MINUTE)

/** One row of the add's tracker. */
export interface TrackerRow {
  label: string
  detail?: string
  state: "done" | "current" | "todo"
  /** The current row's line: a warning for a delay or a closed prompt. */
  tone?: "progress" | "warning" | "error"
  /** The current row failed, so its ring stops turning. */
  failed?: boolean
}

/**
 * The current step's line. A warning or error is announced as `say`, else as the line itself, so
 * a line that changes every minute can say what holds the step once.
 */
export type StepLine = Pick<TrackerRow, "detail" | "tone" | "failed"> & { say?: string }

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

/** Where the backup is saved, as the tracker's first row and the sign sheet say it. */
export const savedLine = (saved?: BackupSaved) =>
  !saved
    ? undefined
    : "securityKey" in saved
    ? copy.savedOnKey
    : fmt(copy.savedIn, { manager: saved.manager })

/** The add's tracker as a sheet shows it. */
export interface TrackerSteps {
  rows: TrackerRow[]
  /** What the sheet announces of the current step: its warning or error, said once. */
  announce?: string
  /** The sweep re-landing, shown as a note below while a failure or prompt holds the step's line. */
  relandingNote: boolean
}

/**
 * The add's four steps, the last one automatic where the pay's approval covers the move. The
 * current one shows the attempt's failure, else `prompt`, else the sweep re-landing while it does,
 * else `line`. A failure or prompt keeps the step's line, and the re-landing shows as a note below.
 */
export function trackerSteps(screen: Tracked, line?: StepLine, prompt?: StepLine): TrackerSteps {
  const { step, relanding, automatic } = screen.progress
  const [saved, pay, confirm, move] = rowLabels(screen.progress)
  const kept = screen.failure ? failedLine(screen.failure) : prompt
  const shown = kept ?? (relanding ? RELANDING : line)
  // Any action in flight, such as a retry, turns a failed step's ring again.
  const retrying = screen.busy || screen.checking
  const at = (n: number): Omit<TrackerRow, "label"> =>
    n === step
      ? {
          state: "current",
          detail: shown?.detail,
          tone: shown?.tone,
          failed: shown?.failed && !retrying,
        }
      : { state: "todo" }
  const rows: TrackerRow[] = [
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
  const announce = shown?.tone && shown.tone !== "progress" ? shown.say ?? shown.detail : undefined
  return {
    rows,
    ...(announce !== undefined && { announce }),
    relandingNote: relanding === true && kept !== undefined,
  }
}
