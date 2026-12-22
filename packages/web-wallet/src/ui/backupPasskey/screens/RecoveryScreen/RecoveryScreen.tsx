import { SheetShell } from "@obsidion/web-ds"
import type { BackupScreenProps } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { panelCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import { BackupStandIn } from "../../BackupPasskeyPanel"

export function RecoveryScreen({ screen, actions }: BackupScreenProps<"recovery">) {
  return (
    <SheetShell hero="warning" title={panelCopy.title}>
      <BackupStandIn screen={screen} actions={actions} />
    </SheetShell>
  )
}
