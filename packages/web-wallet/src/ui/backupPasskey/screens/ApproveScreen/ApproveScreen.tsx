import { useRef } from "react"
import {
  InfoBox,
  KeyStatusRow,
  SheetCard,
  SheetShell,
  type SheetAction,
} from "@zkmoney/design-system"
import { fmt } from "../../../../lib/fmt"
import { useDomLayoutEffect } from "../../../parts/useDomEffect"
import type { BackupScreenProps } from "@zkmoney/wallet-features/flows/backupPasskey/backupScreen"
import { signFacts } from "@zkmoney/wallet-features/flows/backupPasskey/addSheets"
import { MoveFundsScreen } from "../MoveFundsScreen/MoveFundsScreen"
import copy from "@zkmoney/wallet-features/backupPasskey/screens/ApproveScreen/ApproveScreen.copy"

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
    const { securityKey: key, savedDetail, signer } = signFacts(screen)
    const kind = key ? copy.kind.key : copy.kind.passkey
    return (
      <SheetShell
        ref={sheet}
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
  return <MoveFundsScreen ref={sheet} screen={screen} actions={actions} pay={pay} cancel={cancel} />
}
