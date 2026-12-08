import { InfoBox, SheetShell } from "@zkmoney/design-system"
import { fmt } from "../../../../lib/fmt"
import { MoveSteps } from "../../../parts/MoveSteps/MoveSteps"
import stepsCopy from "../../../parts/MoveSteps/MoveSteps.copy"
import { relandingCopy } from "@zkmoney/wallet-features/backupPasskey/backupPasskeyCopy"
import {
  promptsLine,
  type BackupScreenProps,
} from "@zkmoney/wallet-features/flows/backupPasskey/backupScreen"
import trackerCopy from "@zkmoney/wallet-features/backupPasskey/screens/AddTracker/AddTracker.copy"
import {
  finishSheet,
  type FinishSteps as Steps,
  type MoveRowLine,
} from "@zkmoney/wallet-features/flows/backupPasskey/finishSheet"
import { AddTracker, closeAction, retryAction } from "../AddTracker/AddTracker"
import { DelayedSheet } from "../DelayedSheet/DelayedSheet"
import copy from "@zkmoney/wallet-features/backupPasskey/screens/FinishScreen/FinishScreen.copy"

type Finish = BackupScreenProps<"finish">["screen"]

/** The line of `lines` for the prompts left; `one` stands for `none` where `lines` has none. */
const byLeft = (
  lines: { none?: string; one: string; count: `${string}{count}${string}`; several: string },
  left: number | "several",
) => {
  const line = promptsLine(left)
  return line === "count" ? fmt(lines.count, { count: left }) : lines[line] ?? lines.one
}

const ROW_LINE: Record<MoveRowLine, string> = {
  confirming: stepsCopy.confirming,
  preparing: stepsCopy.preparing,
  working: copy.working.detail,
  linkExpiring: copy.working.linkExpiring,
}

/** Step 4's list: the move's rows once they are read, else the add's four steps. */
function FinishSteps({ screen, steps }: { screen: Finish; steps: Steps }) {
  if (!steps.rows)
    return (
      <AddTracker
        screen={screen}
        {...(steps.line && { line: steps.line })}
        {...(steps.prompt && { prompt: steps.prompt })}
      />
    )
  return (
    <>
      <MoveSteps
        caption={trackerCopy.label}
        rows={steps.rows.map(({ label, state, line }) => ({
          label,
          state,
          ...(line && { detail: ROW_LINE[line] }),
        }))}
        {...(steps.warning && { warning: steps.warning })}
      />
      {steps.relanding && <InfoBox title={relandingCopy.title}>{relandingCopy.line}</InfoBox>}
    </>
  )
}

/**
 * A6: the last approvals, one per open paylink taken back and per part of the balance moved. C7 is
 * a closed prompt, shown on the step.
 */
export function FinishScreen({ screen, actions }: BackupScreenProps<"finish">) {
  const sheet = finishSheet(screen)
  const loading = screen.busy || screen.approving
  switch (sheet.kind) {
    case "delayed":
      return <DelayedSheet screen={screen} actions={actions} />
    case "held":
      // A declined prompt's line is its failure, which the tracker shows.
      return (
        <SheetShell
          hero="warning"
          title={sheet.declined ? copy.finishTitle : copy.title}
          lead={sheet.declined ? copy.closed : copy.paused.lead}
          primary={{
            label: sheet.declined ? copy.finish : trackerCopy.tryAgain,
            onClick: actions.retryMove,
            loading: loading || screen.checking,
            testId: "backup-move-retry",
          }}
        >
          <FinishSteps screen={screen} steps={sheet.steps} />
        </SheetShell>
      )
    case "approve":
      return (
        <SheetShell
          hero={screen.failure ? "warning" : "key"}
          title={copy.finishTitle}
          lead={byLeft(copy.lead, sheet.left)}
          primary={{
            label: copy.finish,
            onClick: actions.approveMove,
            loading,
            testId: "backup-move-approve",
          }}
        >
          <FinishSteps screen={screen} steps={sheet.steps} />
        </SheetShell>
      )
    case "failed":
      return (
        <SheetShell
          hero="warning"
          title={copy.title}
          lead={copy.working.lead}
          primary={retryAction(screen, actions)}
        >
          <AddTracker screen={screen} />
        </SheetShell>
      )
    case "automatic":
      return (
        <SheetShell
          hero="key"
          title={copy.automatic.title}
          lead={copy.automatic.lead}
          primary={closeAction(actions, "plain")}
        >
          <AddTracker screen={screen} line={sheet.line} />
        </SheetShell>
      )
    case "working":
      return (
        <SheetShell
          hero="key"
          title={copy.working.title}
          lead={sheet.closes ? copy.working.lead : byLeft(copy.working.keepOpen, sheet.left)}
          primary={sheet.closes ? closeAction(actions, "plain") : undefined}
        >
          <FinishSteps screen={screen} steps={sheet.steps} />
        </SheetShell>
      )
  }
}
