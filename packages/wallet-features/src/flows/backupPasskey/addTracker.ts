import { fmt } from "../../fmt"
import { usdFromCents } from "../../format"
import { addCost } from "../../backupPasskey/backupCost"
import { relandingCopy } from "../../backupPasskey/backupPasskeyCopy"
import copy from "../../backupPasskey/screens/AddTracker/AddTracker.copy"
import { rowLabels } from "../../backupPasskey/screens/AddTracker/trackerSteps"
import { failureLine, type BackupFailure } from "./backupFailure"
import type { BackupSaved, Tracked } from "./backupScreen"

const MINUTE = 60_000

export const minutes = (ms: number) => Math.ceil(ms / MINUTE)

export interface TrackerRow {
  label: string
  detail?: string
  state: "done" | "current" | "todo"
  tone?: "progress" | "warning" | "error"
  failed?: boolean
}

export type StepLine = Pick<TrackerRow, "detail" | "tone" | "failed"> & { say?: string }

export const failedLine = (failure: BackupFailure): StepLine => ({
  detail: failure.kind === "declined" ? copy.closed : failureLine(failure),
  tone: "warning",
  failed: true,
})

const RELANDING: StepLine = { detail: relandingCopy.line, tone: "warning" }

export function delayedLine({ checkedAgoMs }: Pick<Tracked, "checkedAgoMs">): StepLine {
  const detail =
    checkedAgoMs === undefined
      ? copy.delayed
      : checkedAgoMs < MINUTE
      ? copy.checkedNow
      : fmt(copy.checkedAgo, { minutes: Math.floor(checkedAgoMs / MINUTE) })
  return { detail, tone: "warning", say: copy.delayed }
}

export const savedLine = (saved?: BackupSaved) =>
  !saved
    ? undefined
    : "securityKey" in saved
    ? copy.savedOnKey
    : fmt(copy.savedIn, { manager: saved.manager })

export interface TrackerSteps {
  rows: TrackerRow[]
  announce?: string
  relandingNote: boolean
}

export function trackerSteps(screen: Tracked, line?: StepLine, prompt?: StepLine): TrackerSteps {
  const { step, relanding, automatic } = screen.progress
  const [saved, pay, confirm, move] = rowLabels(screen.progress)
  const kept = screen.failure ? failedLine(screen.failure) : prompt
  const shown = kept ?? (relanding ? RELANDING : line)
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
