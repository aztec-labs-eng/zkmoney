import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { StepTracker, type TrackerStep } from "@obsidion/web-ds"
import { formatUnits } from "viem"
import { fmt } from "../../../../lib/fmt"
import { usdFigure } from "../../../../ui/format"
import { failureLine, type BackupFailure } from "../../backupFailure"
import type { BackupSaved, Tracked } from "../../backupScreen"
import copy from "./AddTracker.copy"

const MINUTE = 60_000

/** Dollars, as the balance and the add's Activity row show them. */
export const usd = (atomic: bigint) => usdFigure(formatUnits(atomic, DEFAULT_DECIMALS))

/** The passkey that approves, by the key list's name for it. */
export const approverOf = ({ approver }: Pick<Tracked, "approver">) => approver ?? copy.yourPasskey

/** The current step's line, and its tone where something holds the step up. */
export type StepLine = Pick<TrackerStep, "detail" | "tone">

/** A failure shown on the step it stopped. */
export const failedLine = (failure: BackupFailure): StepLine => ({
  detail: failureLine(failure),
  tone: "warning",
})

/** C6's line: how long ago the chain was last read for the add. */
export function delayedLine({ checkedAgoMs }: Pick<Tracked, "checkedAgoMs">): StepLine {
  const detail =
    checkedAgoMs === undefined
      ? copy.delayed
      : checkedAgoMs < MINUTE
      ? copy.checkedNow
      : fmt(copy.checkedAgo, { minutes: Math.floor(checkedAgoMs / MINUTE) })
  return { detail, tone: "warning" }
}

const savedLine = (saved?: BackupSaved) =>
  !saved
    ? undefined
    : "securityKey" in saved
    ? copy.savedOnKey
    : fmt(copy.savedIn, { manager: saved.manager })

/**
 * The add's four steps, with `line` on the current one. Step 1 is done once an attempt exists, and
 * step 2 holds both the approval and the payment.
 */
export function AddTracker({ screen, line }: { screen: Tracked; line?: StepLine }) {
  const { step } = screen.progress
  const approver = approverOf(screen)
  const at = (n: number): Pick<TrackerStep, "state" | "detail" | "tone"> =>
    n < step ? { state: "done" } : n === step ? { state: "current", ...line } : { state: "todo" }
  const steps: TrackerStep[] = [
    { label: copy.saved, detail: savedLine(screen.saved), state: "done" },
    step > 2
      ? {
          label: fmt(copy.approved, { approver }),
          detail:
            screen.paid === undefined ? undefined : fmt(copy.paid, { amount: usd(screen.paid) }),
          state: "done",
        }
      : { label: fmt(copy.approve, { approver }), ...at(2) },
    step > 3
      ? { label: copy.confirmed, detail: copy.confirmedDetail, state: "done" }
      : { label: step === 3 ? copy.waiting : copy.wait, ...at(3) },
    { label: copy.finish, ...at(4) },
  ]
  return <StepTracker label={copy.label} progress={fmt(copy.progress, { step })} steps={steps} />
}
