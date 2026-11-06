import { SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import type { BackupProgress, BackupScreenProps } from "../../backupScreen"
import { AddTracker, approverOf, failedLine } from "../AddTracker/AddTracker"
import { closeAction, DelayedSheet } from "../AddingScreen/AddingScreen"
import copy from "./FinishScreen.copy"

/**
 * The prompts step 4 still asks for. Refunds come before the move, whose parts are counted once it
 * is planned.
 */
function promptsLeft({ refunds, moved }: BackupProgress): string {
  if (refunds) return copy.several
  const left = moved ? moved.total - moved.included : 1
  return left > 1 ? fmt(copy.count, { count: left }) : copy.one
}

/**
 * A6: the last approvals, one per open paylink taken back and per part of the balance moved. C7 is
 * a closed prompt, shown on the step.
 */
export function FinishScreen({ screen, actions }: BackupScreenProps<"finish">) {
  const approver = approverOf(screen)
  const { ask, failure, progress } = screen
  const loading = screen.busy || screen.approving
  if (screen.delay && !ask) return <DelayedSheet screen={screen} actions={actions} />
  if (screen.declined || screen.paused)
    return (
      <SheetShell
        hero="warning"
        title={copy.title}
        lead={screen.declined ? copy.closed.lead : copy.paused.lead}
        primary={{
          label: screen.declined ? fmt(copy.approve, { approver }) : copy.tryAgain,
          onClick: actions.retryMove,
          loading: loading || screen.checking,
          testId: "backup-move-retry",
        }}
      >
        <AddTracker
          screen={screen}
          line={{
            detail: screen.declined ? copy.closed.detail : copy.paused.detail,
            tone: "warning",
          }}
        />
      </SheetShell>
    )
  if (ask === "approve" || screen.approving) {
    const prompts = promptsLeft(progress)
    return (
      <SheetShell
        hero={failure ? "warning" : "key"}
        title={copy.title}
        lead={fmt(prompts === copy.one ? copy.lead : copy.leadMore, { approver })}
        primary={{
          label: fmt(copy.approve, { approver }),
          onClick: actions.approveMove,
          loading,
          testId: "backup-move-approve",
        }}
      >
        <AddTracker screen={screen} line={failure ? failedLine(failure) : { detail: prompts }} />
      </SheetShell>
    )
  }
  if (failure)
    return (
      <SheetShell
        hero="warning"
        title={copy.title}
        lead={copy.working.lead}
        primary={{
          label: copy.tryAgain,
          onClick: actions.check,
          loading: screen.checking,
          testId: "backup-watch-retry",
        }}
      >
        <AddTracker screen={screen} line={failedLine(failure)} />
      </SheetShell>
    )
  const close = closeAction(actions)
  return (
    <SheetShell
      hero="key"
      title={copy.working.title}
      lead={copy.working.lead}
      primary={close && { ...close, style: "plain" }}
    >
      <AddTracker
        screen={screen}
        line={{
          detail: screen.linkExpiring ? copy.working.linkExpiring : copy.working.detail,
        }}
      />
    </SheetShell>
  )
}
