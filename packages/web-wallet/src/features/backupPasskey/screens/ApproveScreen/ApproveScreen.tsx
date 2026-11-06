import { FactBox, InfoBox, SheetShell, type SheetAction } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { BroadcastStatusRow } from "../../../broadcasts/BroadcastStatusRow/BroadcastStatusRow"
import { costCopy } from "../../backupPasskeyCopy"
import type { BackupPayFacts, BackupScreenProps } from "../../backupScreen"
import {
  AddTracker,
  approveLabel,
  approverOf,
  dollars,
  minutes,
  retryAction,
} from "../AddTracker/AddTracker"
import copy from "./ApproveScreen.copy"

/** The fees the cost is made of, as the funding's Activity sheet names them. */
const feeRows = ({ fees }: BackupPayFacts) =>
  typeof fees === "bigint"
    ? [{ label: costCopy.fees, value: dollars(fees) }]
    : [
        { label: costCopy.withdrawalFee, value: dollars(fees.withdrawal) },
        { label: costCopy.accountChangeFee, value: dollars(fees.accountChange) },
      ]

/**
 * A4: step 2 approves the backup and then pays for it, two prompts on one step (D3). C3 is a closed
 * approval prompt, shown on the step.
 */
export function ApproveScreen({ screen, actions }: BackupScreenProps<"approve">) {
  const approver = approverOf(screen)
  const approve = approveLabel(screen)
  const { failure, busy, pay } = screen
  const hero = failure ? "warning" : "key"
  const cancel: SheetAction | undefined = screen.canCancel
    ? { label: copy.cancel, onClick: actions.cancel, disabled: busy, testId: "backup-cancel" }
    : undefined
  const stays = screen.canCancel && <InfoBox title={copy.stays.title}>{copy.stays.body}</InfoBox>
  if (screen.progress.stage === "sign")
    return (
      <SheetShell
        hero={hero}
        title={approve}
        lead={failure?.kind === "declined" ? copy.closed : copy.lead}
        primary={{
          label: approve,
          onClick: actions.approve,
          loading: busy,
          testId: "backup-approve",
        }}
        secondary={cancel}
      >
        <AddTracker screen={screen} line={{ detail: copy.pick }} />
      </SheetShell>
    )
  if (pay) {
    const amount = dollars(pay.cost)
    return (
      <SheetShell
        hero={hero}
        title={fmt(copy.pay.title, { approver })}
        lead={copy.pay.lead}
        primary={{
          label: fmt(copy.pay.pay, { amount }),
          onClick: actions.fund,
          loading: busy || screen.sending === true,
          testId: "backup-fund-continue",
        }}
        secondary={cancel}
      >
        <AddTracker screen={screen} line={{ detail: fmt(copy.pay.detail, { amount }) }} />
        <FactBox
          facts={[
            {
              label: copy.pay.cost,
              value: amount,
              hint: {
                label: copy.pay.breakdown,
                title: copy.pay.breakdown,
                rows: feeRows(pay),
                note: fmt(copy.pay.note, { sent: dollars(pay.sent), back: dollars(pay.credited) }),
              },
            },
            {
              label: copy.pay.time,
              value: fmt(copy.pay.timeValue, { minutes: minutes(pay.takesMs) }),
            },
          ]}
        />
        {stays}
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
          ? retryAction(screen, actions)
          : { label: copy.ready.pay, onClick: actions.fund, disabled: true, loading: true }
      }
      secondary={cancel}
    >
      <AddTracker screen={screen} line={{ detail: copy.ready.detail }} />
      {screen.sipa && <BroadcastStatusRow address={screen.sipa.toLowerCase()} />}
      {stays}
    </SheetShell>
  )
}
