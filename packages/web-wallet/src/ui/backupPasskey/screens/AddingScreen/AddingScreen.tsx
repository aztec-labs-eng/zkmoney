import { SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import type { BackupScreenProps } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import {
  AddTracker,
  closeAction,
  minutes,
  retryAction,
  type StepLine,
} from "../AddTracker/AddTracker"
import { DelayedSheet } from "../DelayedSheet/DelayedSheet"
import copy from "@obsidion/wallet-features/backupPasskey/screens/AddingScreen/AddingScreen.copy"

/**
 * A5 and B9: the add waits on the network after paying, safe to close. C6 once it is delayed.
 */
export function AddingScreen({ screen, actions }: BackupScreenProps<"adding">) {
  if (screen.delay) return <DelayedSheet screen={screen} actions={actions} />
  const { timing, failure } = screen
  const line: StepLine | undefined = timing
    ? {
        detail:
          timing.leftMs > 0 ? fmt(copy.left, { minutes: minutes(timing.leftMs) }) : copy.almost,
      }
    : screen.progress.stage === "landing"
    ? { detail: copy.landing }
    : undefined
  return (
    <SheetShell
      hero={failure ? "warning" : "key"}
      title={copy.title}
      lead={
        screen.progress.automatic
          ? copy.automatic
          : screen.progress.partlyApproved
          ? copy.partlyApproved
          : copy.lead
      }
      primary={failure ? retryAction(screen, actions) : closeAction(actions, "plain")}
      secondary={failure ? closeAction(actions) : undefined}
    >
      <AddTracker screen={screen} line={line} />
    </SheetShell>
  )
}
