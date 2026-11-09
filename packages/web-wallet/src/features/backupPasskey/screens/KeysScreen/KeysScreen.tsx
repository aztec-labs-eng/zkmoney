import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A1, the key list's add. Today's add row stands in for ZKM-1860's sheet. */
export function KeysScreen({ screen, actions }: BackupScreenProps<"keys">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
