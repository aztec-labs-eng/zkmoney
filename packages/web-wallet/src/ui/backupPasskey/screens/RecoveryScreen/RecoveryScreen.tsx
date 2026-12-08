import { SheetShell } from "@zkmoney/design-system"
import type { BackupScreenProps } from "@zkmoney/wallet-features/flows/backupPasskey/backupScreen"
import { panelCopy } from "@zkmoney/wallet-features/backupPasskey/backupPasskeyCopy"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/**
 * Funding that has to go back: today's recovery card in the sheet frame. Its mark stays a warning
 * once the funds are back, since the backup was still not added.
 */
export function RecoveryScreen({ screen, actions }: BackupScreenProps<"recovery">) {
  return (
    <SheetShell hero="warning" title={panelCopy.title}>
      <BackupStandIn screen={screen} actions={actions} />
    </SheetShell>
  )
}
