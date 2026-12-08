import { FactBox, InfoBox, KeyStatusRow, SheetCard, SheetShell } from "@zkmoney/design-system"
import { usdFromCents } from "../../../parts/format"
import { addCost } from "@zkmoney/wallet-features/backupPasskey/backupCost"
import { failureLine } from "@zkmoney/wallet-features/flows/backupPasskey/backupFailure"
import { relandingCopy } from "@zkmoney/wallet-features/backupPasskey/backupPasskeyCopy"
import type { BackupScreenProps } from "@zkmoney/wallet-features/flows/backupPasskey/backupScreen"
import { doneKeys } from "@zkmoney/wallet-features/flows/backupPasskey/addSheets"
import copy from "@zkmoney/wallet-features/backupPasskey/screens/DoneScreen/DoneScreen.copy"

/** A7: the backup is added. Done reads the keys again and ends the attempt. */
export function DoneScreen({ screen, actions }: BackupScreenProps<"done">) {
  const { paid, failure, relanding } = screen
  return (
    <SheetShell
      hero="protected"
      title={copy.title}
      lead={copy.lead}
      primary={{ label: copy.done, onClick: actions.finish, testId: "backup-done" }}
    >
      <SheetCard label={copy.keys}>
        {doneKeys(screen).map(({ key, name, detail, securityKey }) => (
          <KeyStatusRow
            key={key}
            name={name}
            detail={detail}
            status="added"
            {...(securityKey && { icon: "security-key" as const })}
          />
        ))}
      </SheetCard>
      {paid !== undefined && (
        <FactBox facts={[{ label: copy.cost, value: usdFromCents(addCost(paid).fee) }]} />
      )}
      {relanding && <InfoBox title={relandingCopy.title}>{relandingCopy.line}</InfoBox>}
      {failure && (
        <p className="zkm-field__error" role="alert" style={{ margin: 0 }}>
          {failureLine(failure)}
        </p>
      )}
    </SheetShell>
  )
}
