import { useRef } from "react"
import { KeyStatusRow, SheetCard, SheetShell, type SheetAction } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useDomLayoutEffect } from "../../../../ui/useDomEffect"
import { BroadcastStatusRow } from "../../../broadcasts/BroadcastStatusRow/BroadcastStatusRow"
import type { BackupScreenProps } from "../../backupScreen"
import { AddTracker, approverOf, retryAction } from "../AddTracker/AddTracker"
import { MoveFundsSheet } from "../MoveFundsScreen/MoveFundsScreen"
import copy from "./ApproveScreen.copy"

/**
 * A4: step 2 approves the backup; B8, step 3, then pays for it and authorizes the move. C3 is a
 * closed approval prompt, shown on the step.
 */
export function ApproveScreen({ screen, actions }: BackupScreenProps<"approve">) {
  const approver = approverOf(screen)
  const { failure, busy, pay } = screen
  const shown = screen.progress.stage === "sign" ? "sign" : pay ? "pay" : "ready"
  const sheet = useRef<HTMLDivElement>(null)
  // The card keeps its scroll when one of these sheets replaces another; each opens at its top.
  useDomLayoutEffect(() => {
    const card = sheet.current?.closest<HTMLElement>(".ww-modal")
    if (card) card.scrollTop = 0
  }, [shown])
  const hero = failure ? "warning" : "key"
  const cancel: SheetAction | undefined = screen.canCancel
    ? {
        label: copy.cancel,
        onClick: () => actions.askCancel(),
        disabled: busy,
        testId: "backup-cancel",
      }
    : undefined
  if (shown === "sign")
    return (
      <SheetShell
        ref={sheet}
        hero={hero}
        title={copy.title}
        lead={failure?.kind === "declined" ? copy.closed : copy.lead}
        primary={{
          label: copy.confirm,
          onClick: actions.approve,
          loading: busy,
          testId: "backup-approve",
        }}
        secondary={cancel}
        note={copy.pick}
      >
        <SheetCard>
          <KeyStatusRow
            name={copy.passkey}
            detail={screen.approver ?? copy.unnamed}
            status="added"
          />
        </SheetCard>
        <AddTracker screen={screen} />
      </SheetShell>
    )
  if (pay)
    return (
      <MoveFundsSheet ref={sheet} screen={screen} actions={actions} pay={pay} cancel={cancel} />
    )
  // The driver publishes the deposit address, then reads what the payment needs.
  return (
    <SheetShell
      ref={sheet}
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
    </SheetShell>
  )
}
