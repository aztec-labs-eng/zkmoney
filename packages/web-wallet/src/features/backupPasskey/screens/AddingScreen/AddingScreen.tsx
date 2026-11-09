import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A5 and C6. Today's panel stands in for ZKM-1862's sheet. */
export function AddingScreen({ screen, actions }: BackupScreenProps<"adding">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
