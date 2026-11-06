import { ChecklistRow, SheetCard, SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import type { BackupKey, BackupScreenProps } from "../../backupScreen"
import copy from "./FirstPasskeyScreen.copy"

/** What the user calls a passkey: their name for it, else its manager. */
const where = (key: BackupKey | undefined) => key && (key.name || key.provider)

/**
 * B4, signed in with the backup: entered from A1's button, or raised over the step only the first
 * passkey can sign. Names the key signed in and the one to sign in with. A one-key account does not
 * list the session's key, so that row may have no name.
 */
export function FirstPasskeyScreen({ screen, actions }: BackupScreenProps<"firstPasskey">) {
  const signing = where(screen.keys.find((key) => key.signsHere))
  const needed = where(
    screen.keys.find((key) => key.role === "sign-up") ?? screen.keys.find((key) => !key.signsHere),
  )
  return (
    <SheetShell
      hero="warning"
      title={copy.title}
      lead={copy.lead}
      {...(actions.act && {
        primary: {
          label: copy.signOut,
          onClick: () => actions.act?.("signOut"),
          testId: "backup-first-passkey-sign-out",
        },
      })}
      secondary={{
        label: copy.close,
        onClick: () => (screen.under ? actions.dismiss() : actions.start()),
      }}
    >
      <SheetCard>
        <ChecklistRow
          done
          label={copy.backup}
          detail={signing ? fmt(copy.signedIn.at, { where: signing }) : copy.signedIn.plain}
        />
        <ChecklistRow
          done={false}
          label={copy.signUp}
          detail={needed ? fmt(copy.needed.at, { where: needed }) : copy.needed.plain}
        />
      </SheetCard>
    </SheetShell>
  )
}
