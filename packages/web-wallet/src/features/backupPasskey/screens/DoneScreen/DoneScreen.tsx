import { FactBox, KeyStatusRow, SheetCard, SheetShell } from "@obsidion/web-ds"
import { failureLine } from "../../backupFailure"
import type { BackupKey, BackupSaved, BackupScreenProps } from "../../backupScreen"
import { usd } from "../AddTracker/AddTracker"
import copy from "./DoneScreen.copy"

const ROLE = { "sign-up": copy.signUp, "backup": copy.backup, "unknown": copy.other } as const

const keyDetail = ({ name, provider }: Pick<BackupKey, "name" | "provider">) =>
  [name, provider].filter(Boolean).join(copy.separator) || copy.added

const savedDetail = (saved?: BackupSaved) =>
  !saved ? copy.added : "securityKey" in saved ? copy.securityKey : saved.manager

/**
 * A7: the backup is added. A key read from before the add lists the sign-up key alone, so the new
 * backup is named from the attempt until Done reads the keys again.
 */
export function DoneScreen({ screen, actions }: BackupScreenProps<"done">) {
  const { keys, saved, paid, failure } = screen
  return (
    <SheetShell
      hero="success"
      title={copy.title}
      lead={copy.lead}
      primary={{ label: copy.done, onClick: actions.finish, testId: "backup-done" }}
    >
      <SheetCard label={copy.keys}>
        {keys.map((key) => (
          <KeyStatusRow
            key={key.pubkeyHex}
            name={ROLE[key.role]}
            detail={keyDetail(key)}
            status="added"
          />
        ))}
        {keys.length < 2 && (
          <KeyStatusRow name={copy.backup} detail={savedDetail(saved)} status="added" />
        )}
      </SheetCard>
      {paid !== undefined && <FactBox facts={[{ label: copy.cost, value: usd(paid) }]} />}
      {failure && (
        <p className="ww-search__error" role="alert">
          {failureLine(failure)}
        </p>
      )}
    </SheetShell>
  )
}
