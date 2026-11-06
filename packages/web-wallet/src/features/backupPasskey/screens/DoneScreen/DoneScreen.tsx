import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A7. Today's panel stands in for ZKM-1862's sheet. */
export function DoneScreen({ screen, actions }: BackupScreenProps<"done">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
