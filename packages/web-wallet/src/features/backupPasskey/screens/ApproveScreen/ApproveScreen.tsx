import { FactBox, SheetShell, type SheetAction } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { BroadcastStatusRow } from "../../../broadcasts/BroadcastStatusRow/BroadcastStatusRow"
import type { BackupFailure } from "../../backupFailure"
import type { BackupScreenProps } from "../../backupScreen"
import {
  AddTracker,
  approverOf,
  failedLine as stepFailed,
  usd,
  type StepLine,
} from "../AddTracker/AddTracker"
import copy from "./ApproveScreen.copy"

const MINUTE = 60_000

const failedLine = (failure: BackupFailure): StepLine =>
  failure.kind === "declined"
    ? { detail: copy.closed.detail, tone: "warning" }
    : stepFailed(failure)

/**
 * A4: step 2 approves the backup and then pays for it, two prompts on one step (D3). C3 is a failed
 * approval, shown on the step.
 */
export function ApproveScreen({ screen, actions }: BackupScreenProps<"approve">) {
  const approver = approverOf(screen)
  const { failure, busy, pay } = screen
  const hero = failure ? "warning" : "key"
  const cancel: SheetAction | undefined = screen.canCancel
    ? { label: copy.cancel, onClick: actions.cancel, disabled: busy, testId: "backup-cancel" }
    : undefined
  if (screen.progress.stage === "sign")
    return (
      <SheetShell
        hero={hero}
        title={fmt(copy.title, { approver })}
        lead={failure?.kind === "declined" ? copy.closed.lead : copy.lead}
        primary={{
          label: fmt(copy.approve, { approver }),
          onClick: actions.approve,
          loading: busy,
          testId: "backup-approve",
        }}
        secondary={cancel}
      >
        <AddTracker screen={screen} line={failure ? failedLine(failure) : { detail: copy.pick }} />
      </SheetShell>
    )
  if (pay) {
    const amount = usd(pay.sent - pay.credited)
    return (
      <SheetShell
        hero={hero}
        title={fmt(copy.pay.title, { approver })}
        lead={copy.pay.lead}
        primary={{
          label: fmt(copy.pay.pay, { amount }),
          onClick: actions.fund,
          loading: busy,
          testId: "backup-fund-continue",
        }}
        secondary={cancel}
      >
        <AddTracker
          screen={screen}
          line={failure ? failedLine(failure) : { detail: fmt(copy.pay.detail, { amount }) }}
        />
        <FactBox
          facts={[
            { label: copy.pay.cost, value: amount },
            {
              label: copy.pay.time,
              value: fmt(copy.pay.timeValue, { minutes: Math.round(pay.takesMs / MINUTE) }),
            },
          ]}
        />
      </SheetShell>
    )
  }
  // The driver publishes the deposit address, then reads what the payment needs.
  return (
    <SheetShell
      hero={hero}
      title={copy.ready.title}
      lead={fmt(copy.ready.lead, { approver })}
      primary={
        failure
          ? {
              label: copy.tryAgain,
              onClick: actions.check,
              loading: screen.checking,
              testId: "backup-watch-retry",
            }
          : { label: copy.ready.pay, onClick: actions.fund, disabled: true, loading: true }
      }
      secondary={cancel}
    >
      <AddTracker
        screen={screen}
        line={failure ? failedLine(failure) : { detail: copy.ready.detail }}
      />
      {screen.sipa && <BroadcastStatusRow address={screen.sipa.toLowerCase()} />}
    </SheetShell>
  )
}
