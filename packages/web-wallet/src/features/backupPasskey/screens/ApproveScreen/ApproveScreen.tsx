import { useRef } from "react"
import { InfoBox, KeyStatusRow, SheetCard, SheetShell, type SheetAction } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useDomLayoutEffect } from "../../../../ui/useDomEffect"
import type { BackupScreenProps } from "@obsidion/wallet-features/engine/backupPasskey/backupScreen"
import { AddTracker, retryAction } from "../AddTracker/AddTracker"
import { stepCounter } from "../AddTracker/trackerSteps"
import { MoveFundsSheet } from "../MoveFundsScreen/MoveFundsScreen"
import moveCopy from "@obsidion/wallet-features/backupPasskey/screens/MoveFundsScreen/MoveFundsScreen.copy"
import trackerCopy from "@obsidion/wallet-features/backupPasskey/screens/AddTracker/AddTracker.copy"
import copy from "@obsidion/wallet-features/backupPasskey/screens/ApproveScreen/ApproveScreen.copy"

/**
 * B6: step 2 approves the backup; B8, on the same step, then pays for it and authorizes the move. C3 is a
 * closed approval prompt, shown on the step.
 */
export function ApproveScreen({ screen, actions }: BackupScreenProps<"approve">) {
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
  if (shown === "sign") {
    const key = screen.savedIn !== undefined && "securityKey" in screen.savedIn
    const kind = key ? copy.kind.key : copy.kind.passkey
    // A resumed attempt says where the backup is, not when it was saved.
    const savedDetail = screen.savedJustNow
      ? copy.saved
      : screen.savedIn === undefined
      ? undefined
      : "securityKey" in screen.savedIn
      ? trackerCopy.savedOnKey
      : fmt(trackerCopy.savedIn, { manager: screen.savedIn.manager })
    // The browser's prompt names the manager, so the sheet does too.
    const signer = screen.approverManager ?? screen.approver
    return (
      <SheetShell
        ref={sheet}
        eyebrow={stepCounter(screen.progress)}
        hero={hero}
        title={fmt(copy.title, { kind })}
        lead={failure?.kind === "declined" ? copy.closed : copy.lead}
        primary={{
          label: fmt(copy.confirm, { kind }),
          onClick: actions.approve,
          loading: busy,
          testId: "backup-approve",
        }}
        secondary={cancel}
      >
        <SheetCard label={copy.adding}>
          <KeyStatusRow
            name={fmt(copy.added, { kind })}
            detail={savedDetail}
            {...(key && { icon: "security-key" as const })}
          />
        </SheetCard>
        <SheetCard label={copy.approveWith}>
          <KeyStatusRow name={copy.passkey} detail={signer ?? copy.unnamed} status="added" />
        </SheetCard>
        <InfoBox>
          {signer ? fmt(copy.pick, { approver: signer, kind }) : fmt(copy.pickUnnamed, { kind })}
        </InfoBox>
      </SheetShell>
    )
  }
  if (pay)
    return (
      <MoveFundsSheet ref={sheet} screen={screen} actions={actions} pay={pay} cancel={cancel} />
    )
  // B8 until the payment's figures are read, while the driver publishes the deposit address.
  return (
    <SheetShell
      ref={sheet}
      hero={hero}
      title={moveCopy.title}
      lead={moveCopy.leadUntimed}
      primary={
        failure
          ? retryAction(screen, actions)
          : {
              label: copy.pay,
              onClick: actions.fund,
              disabled: true,
              testId: "backup-fund-continue",
            }
      }
      secondary={cancel}
      footnote={moveCopy.note}
    >
      <AddTracker screen={screen} />
    </SheetShell>
  )
}
