import { FactBox, InfoBox, KeyStatusRow, SheetCard, SheetShell } from "@obsidion/web-ds"
import { usdFromCents } from "../../../../ui/format"
import { addCost } from "@obsidion/wallet-features/backupPasskey/backupCost"
import { failureLine } from "@obsidion/wallet-features/engine/backupPasskey/backupFailure"
import { relandingCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  BackupKey,
  BackupSaved,
  BackupScreenProps,
} from "@obsidion/wallet-features/engine/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/DoneScreen/DoneScreen.copy"

const ROLE = { "sign-up": copy.signUp, "backup": copy.backup, "unknown": copy.other } as const

/** Where the key lives, as the browser's prompt names it; its own name where no manager is known. */
const keyDetail = ({ name, provider }: Pick<BackupKey, "name" | "provider">) =>
  provider || name || copy.unnamed

const savedDetail = (saved?: BackupSaved) =>
  !saved ? copy.added : "securityKey" in saved ? copy.securityKey : saved.manager

/** A7: the backup is added. Done reads the keys again and ends the attempt. */
export function DoneScreen({ screen, actions }: BackupScreenProps<"done">) {
  const { keys, unlisted, paid, failure, relanding } = screen
  return (
    <SheetShell
      hero="protected"
      title={copy.title}
      lead={copy.lead}
      primary={{ label: copy.done, onClick: actions.finish, testId: "backup-done" }}
    >
      <SheetCard label={copy.keys}>
        {keys.length === 0 && (
          <KeyStatusRow name={copy.signUp} detail={copy.first} status="added" />
        )}
        {keys.map((key) => (
          <KeyStatusRow
            key={key.pubkeyHex}
            name={ROLE[key.role]}
            detail={keyDetail(key)}
            status="added"
          />
        ))}
        {unlisted && (
          <KeyStatusRow
            name={copy.backup}
            detail={savedDetail(unlisted.savedIn)}
            status="added"
            {...(unlisted.savedIn &&
              "securityKey" in unlisted.savedIn && { icon: "security-key" as const })}
          />
        )}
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
