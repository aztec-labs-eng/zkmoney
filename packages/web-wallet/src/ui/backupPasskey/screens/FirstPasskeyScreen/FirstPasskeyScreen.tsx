import { ChecklistRow, SheetCard, SheetShell } from "@obsidion/web-ds"
import { backupPasskeySettingsEnabled } from "../../../../config/features"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { BackupStandIn } from "../../BackupPasskeyPanel"
import { reportBlockAction } from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import {
  keyName,
  type BackupScreenProps,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/FirstPasskeyScreen/FirstPasskeyScreen.copy"

/**
 * B4, signed in with the backup: entered from A1's button, or raised over the step only the first
 * passkey can sign. Names the key signed in and the one to sign in with. A one-key account does not
 * list the session's key, so that row may have no name. With the flag off, a saved attempt keeps
 * today's line.
 */
export function FirstPasskeyScreen({ screen, actions }: BackupScreenProps<"firstPasskey">) {
  const { telemetry } = useSession().page.platform
  if (!backupPasskeySettingsEnabled) return <BackupStandIn screen={screen} actions={actions} />
  const { keys } = screen
  const signingName = keyName(keys.find((key) => key.signsHere))
  const neededName = keyName(
    keys.find((key) => key.role === "sign-up" && !key.signsHere) ??
      keys.find((key) => !key.signsHere),
  )
  return (
    <SheetShell
      hero="warning"
      title={copy.title}
      lead={copy.lead}
      primary={{
        label: copy.signOut,
        onClick: () => {
          reportBlockAction(telemetry, "firstPasskey", "signOut")
          actions.act?.("signOut")
        },
        testId: "backup-first-passkey-sign-out",
      }}
      secondary={{
        label: copy.close,
        onClick: () => actions.close?.(),
        testId: "backup-first-passkey-close",
      }}
    >
      <SheetCard>
        <ChecklistRow
          done
          label={copy.backup}
          detail={signingName ? fmt(copy.signedIn.at, { where: signingName }) : copy.signedIn.plain}
        />
        <ChecklistRow
          done={false}
          label={copy.signUp}
          detail={neededName ? fmt(copy.needed.at, { where: neededName }) : copy.needed.plain}
        />
      </SheetCard>
    </SheetShell>
  )
}
