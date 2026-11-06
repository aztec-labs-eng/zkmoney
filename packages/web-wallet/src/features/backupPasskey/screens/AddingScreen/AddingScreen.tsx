import { FactBox, SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import type { BackupActions, BackupScreenProps, Tracked } from "../../backupScreen"
import { AddTracker, delayedLine, failedLine } from "../AddTracker/AddTracker"
import copy from "./AddingScreen.copy"

const MINUTE = 60_000

export const closeAction = (actions: BackupActions) =>
  actions.close && { label: copy.close, onClick: actions.close, testId: "backup-close" }

/**
 * C6: a paid add held past its time, by the route, or on the sponsor's uses. The funds are safe
 * and there is nothing to cancel, so the sheet only offers a fresh check.
 */
export function DelayedSheet({ screen, actions }: { screen: Tracked; actions: BackupActions }) {
  return (
    <SheetShell
      hero="warning"
      title={copy.delayed.title}
      lead={copy.delayed.lead}
      primary={{
        label: copy.delayed.checkAgain,
        onClick: actions.check,
        loading: screen.checking,
        testId: "backup-check-again",
      }}
      secondary={closeAction(actions)}
    >
      <AddTracker screen={screen} line={delayedLine(screen)} />
      <FactBox facts={[{ label: copy.delayed.cancel, value: copy.delayed.cancelValue }]} />
    </SheetShell>
  )
}

/** A5: the add waits on the network after paying, safe to close. C6 once it is delayed. */
export function AddingScreen({ screen, actions }: BackupScreenProps<"adding">) {
  if (screen.delay) return <DelayedSheet screen={screen} actions={actions} />
  const { timing, failure } = screen
  const line = failure
    ? failedLine(failure)
    : timing
    ? {
        detail:
          timing.leftMs > 0
            ? fmt(copy.left, { minutes: Math.ceil(timing.leftMs / MINUTE) })
            : copy.almost,
      }
    : screen.progress.stage === "landing"
    ? { detail: copy.landing }
    : undefined
  const close = closeAction(actions)
  return (
    <SheetShell
      hero={failure ? "warning" : "key"}
      title={copy.title}
      lead={
        timing ? fmt(copy.lead, { minutes: Math.round(timing.takesMs / MINUTE) }) : copy.leadUntimed
      }
      primary={
        failure
          ? {
              label: copy.tryAgain,
              onClick: actions.check,
              loading: screen.checking,
              testId: "backup-watch-retry",
            }
          : close && { ...close, style: "plain" }
      }
      secondary={failure ? close : undefined}
    >
      <AddTracker screen={screen} line={line} />
    </SheetShell>
  )
}
